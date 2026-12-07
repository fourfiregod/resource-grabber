import { chromium } from "playwright-core";
import { fetch } from "undici";
import type { CrawlProgressEvent, CrawlResult, ResourceCategory, ResourceSource } from "../shared/types.js";
import {
  extractFromHtml,
  extractP2PAndCloudFromText,
  extractSubpageLinks,
  extractUrlsFromCss,
  extractUrlsFromScriptText,
  mergeCandidates,
  resolveUrl,
  type RawCandidate
} from "./extractor.js";
import { buildBrowserHeaders, detectSystemProxy, findLocalBrowser, getHttpDispatcher } from "./proxy.js";

function decodeHtmlBuffer(buf: Buffer, contentType: string): string {
  const ctLower = contentType.toLowerCase();
  let charset = "";
  const ctMatch = ctLower.match(/charset\s*=\s*["']?([a-z0-9_-]+)/i);
  if (ctMatch) charset = ctMatch[1];

  if (!charset) {
    const headLatin = buf.subarray(0, 2048).toString("latin1");
    const metaMatch =
      headLatin.match(/<meta[^>]+charset\s*=\s*["']?([a-z0-9_-]+)/i) ||
      headLatin.match(/content\s*=\s*["'][^"']*charset\s*=\s*([a-z0-9_-]+)/i);
    if (metaMatch) charset = metaMatch[1].toLowerCase();
  }

  if (charset === "gb2312" || charset === "gbk" || charset === "gb18030") {
    try {
      return new TextDecoder("gb18030").decode(buf);
    } catch {
      return buf.toString("utf8");
    }
  }
  return buf.toString("utf8");
}

function normalizePageKey(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    for (const key of ["utm_source", "utm_medium", "utm_campaign", "from", "spm_id_from", "vd_source"]) {
      u.searchParams.delete(key);
    }
    let s = u.toString();
    if (s.endsWith("/") && u.pathname.length > 1) s = s.slice(0, -1);
    return s;
  } catch {
    return null;
  }
}

function isLikelyDynamicOrVideoPage(html: string, url: string, foundCount: number): boolean {
  const lower = html.toLowerCase();
  const hasPlayerHint =
    /<video[\s>]/i.test(html) ||
    /dplayer|artplayer|video-js|hls\.js|ckplayer|xgplayer|jwplayer|player\.html|playurl|m3u8/i.test(lower) ||
    /\/(?:play|watch|vodplay|video|ep|episode)\b/i.test(url.toLowerCase());
  if (hasPlayerHint) return true;

  const scriptCount = (html.match(/<script\b/gi) || []).length;
  const hasSpaRoot = /id=["'](?:app|root|__next|__nuxt)["']/i.test(html);
  if (hasSpaRoot && scriptCount >= 3 && foundCount < 6) return true;

  return false;
}

function isSniffableMime(contentType: string): ResourceCategory | null {
  const ct = contentType.toLowerCase();
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/") || ct.includes("mpegurl") || ct.includes("dash+xml")) return "video";
  if (ct.startsWith("audio/")) return "audio";
  if (ct.includes("x-bittorrent")) return "torrent";
  if (ct.startsWith("font/") || ct.includes("woff")) return "font";
  if (ct.includes("application/pdf")) return "document";
  return null;
}

/**
 * Smart Hybrid BFS Site Crawler (for small/medium websites):
 * Phase 1: High-concurrency same-host BFS HTTP crawl (up to maxPages).
 * Phase 2: Targeted Playwright deep-sniff on up to 5 dynamic/video pages (if local Chrome/Edge exists).
 * Supports graceful early stop via AbortSignal, returning all resources collected so far.
 */
export async function crawlSite(
  targetUrl: string,
  options?: { maxPages?: number; signal?: AbortSignal },
  onProgress?: (ev: CrawlProgressEvent) => void
): Promise<CrawlResult> {
  const startTime = Date.now();
  const maxPages = Math.max(5, Math.min(300, Number(options?.maxPages) || 50));
  const signal = options?.signal;
  const proxy = detectSystemProxy();
  const dispatcher = getHttpDispatcher();

  const candidates: RawCandidate[] = [];
  const visited = new Set<string>();
  const queue: string[] = [];
  const dynamicPages: { url: string; priority: number }[] = [];
  const dynamicSeen = new Set<string>();

  const rootKey = normalizePageKey(targetUrl) || targetUrl;
  visited.add(rootKey);
  queue.push(targetUrl);

  let mainTitle = "";
  let mainFinalUrl = targetUrl;
  let pagesCrawled = 0;
  const cssQueue = new Set<string>();

  onProgress?.({
    stage: "init",
    message: `正在启动全站抓取（同站递归，上限 ${maxPages} 页）...`,
    percent: 4,
    foundSoFar: 0,
    pagesCrawled: 0,
    maxPages
  });

  // Phase 1: Multi-level BFS HTTP crawl (6 concurrent workers)
  const concurrency = 6;
  let activeWorkers = 0;

  await new Promise<void>((resolveAll) => {
    const pump = () => {
      if (signal?.aborted) {
        if (activeWorkers === 0) resolveAll();
        return;
      }
      while (activeWorkers < concurrency && queue.length > 0 && pagesCrawled + activeWorkers < maxPages) {
        const nextUrl = queue.shift()!;
        activeWorkers++;
        (async () => {
          try {
            const resp = await fetch(nextUrl, {
              method: "GET",
              headers: buildBrowserHeaders(mainFinalUrl),
              redirect: "follow",
              dispatcher,
              signal: signal
                ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
                : AbortSignal.timeout(15000)
            });
            if (!resp.ok) return;
            const ct = (resp.headers.get("content-type") || "").toLowerCase();
            if (!ct.includes("text/html") && !ct.includes("application/xhtml") && ct !== "") {
              return;
            }
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length > 4_000_000) return;

            const finalUrl = resp.url || nextUrl;
            const finalKey = normalizePageKey(finalUrl);
            if (finalKey) visited.add(finalKey);

            const html = decodeHtmlBuffer(buf, ct);
            const extracted = extractFromHtml(html, finalUrl);
            const isEntry = pagesCrawled === 0;
            if (isEntry) {
              mainTitle = extracted.pageTitle;
              mainFinalUrl = finalUrl;
            }

            pagesCrawled++;
            for (const c of extracted.candidates) {
              candidates.push({
                ...c,
                source: isEntry ? c.source : "subpage",
                pageUrl: finalUrl,
                pageTitle: extracted.pageTitle || mainTitle
              });
            }

            if (!dynamicSeen.has(finalUrl) && isLikelyDynamicOrVideoPage(html, finalUrl, extracted.candidates.length)) {
              dynamicSeen.add(finalUrl);
              const isVideoPath = /\/(?:play|watch|vodplay|video|ep|episode)\b/i.test(finalUrl.toLowerCase());
              dynamicPages.push({ url: finalUrl, priority: isVideoPath ? 10 : isEntry ? 8 : 5 });
            }

            if (pagesCrawled < maxPages && queue.length < maxPages * 3) {
              const links = extractSubpageLinks(html, finalUrl, 40);
              for (const link of links) {
                const k = normalizePageKey(link);
                if (!k || visited.has(k)) continue;
                visited.add(k);
                queue.push(link);
              }
            }

            const pct = Math.min(72, 6 + Math.round((pagesCrawled / maxPages) * 66));
            onProgress?.({
              stage: "site-bfs",
              message: `全站扫描中：已扫 ${pagesCrawled}/${maxPages} 页（待扫 ${queue.length} 页），发现 ${candidates.length} 个候选资源...`,
              percent: pct,
              foundSoFar: candidates.length,
              pagesCrawled,
              maxPages
            });
          } catch {
            // Skip failed/timed-out subpage
          } finally {
            activeWorkers--;
            if (signal?.aborted || (queue.length === 0 && activeWorkers === 0) || (pagesCrawled >= maxPages && activeWorkers === 0)) {
              if (activeWorkers === 0) resolveAll();
            } else {
              pump();
            }
          }
        })();
      }
      if (activeWorkers === 0) resolveAll();
    };
    pump();
  });

  // Fetch entry-page external stylesheets if not aborted
  if (!signal?.aborted && cssQueue.size > 0) {
    await Promise.all(
      Array.from(cssQueue).map(async (cssUrl) => {
        try {
          const resp = await fetch(cssUrl, {
            method: "GET",
            headers: buildBrowserHeaders(mainFinalUrl),
            dispatcher,
            signal: AbortSignal.timeout(8000)
          });
          if (!resp.ok) return;
          const cssText = await resp.text();
          for (const u of extractUrlsFromCss(cssText)) {
            const resolved = resolveUrl(u, cssUrl);
            if (resolved) candidates.push({ url: resolved, source: "css", pageUrl: mainFinalUrl, pageTitle: mainTitle });
          }
        } catch {}
      })
    );
  }

  // Phase 2: Hybrid browser deep-sniff for dynamic/video pages (up to 5 pages)
  const browserInfo = findLocalBrowser();
  const targetsToSniff = dynamicPages
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 5)
    .map((d) => d.url);

  if (!signal?.aborted && browserInfo && targetsToSniff.length > 0) {
    onProgress?.({
      stage: "hybrid-sniff",
      message: `检测到 ${targetsToSniff.length} 个动态/视频页面，正在启动浏览器补抓流媒体与懒加载资源...`,
      percent: 78,
      foundSoFar: candidates.length,
      pagesCrawled,
      maxPages
    });

    let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
    try {
      browser = await chromium.launch({
        executablePath: browserInfo.executablePath,
        headless: true,
        args: ["--disable-blink-features=AutomationControlled", "--no-sandbox", "--disable-gpu"]
      });
      const context = await browser.newContext({
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        viewport: { width: 1366, height: 850 },
        ignoreHTTPSErrors: true,
        ...(proxy ? { proxy: { server: proxy } } : {})
      });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => undefined });
      });

      let idx = 0;
      const sniffWorkers = Array.from({ length: Math.min(2, targetsToSniff.length) }, async () => {
        while (idx < targetsToSniff.length && !signal?.aborted) {
          const pageUrl = targetsToSniff[idx++];
          const tab = await context.newPage();
          let tabTitle = mainTitle;
          tab.on("response", async (resp) => {
            try {
              const u = resp.url();
              if (!u.startsWith("http") || resp.status() >= 400) return;
              const headers = resp.headers();
              const ct = (headers["content-type"] || "").toLowerCase();
              const len = headers["content-length"] ? Number(headers["content-length"]) : undefined;

              if (
                ct.includes("mpegurl") ||
                /\.m3u8(?:\?|$)/i.test(u) ||
                ((ct.includes("text/plain") || ct.includes("octet-stream")) && (!len || len < 512_000))
              ) {
                const body = await resp.text().catch(() => "");
                if (body.trimStart().startsWith("#EXTM3U")) {
                  candidates.push({
                    url: u,
                    source: "network",
                    hintCategory: "video",
                    contentType: "application/vnd.apple.mpegurl",
                    isStream: true,
                    pageUrl,
                    pageTitle: tabTitle
                  });
                  return;
                }
              }

              const cat = isSniffableMime(ct);
              if (cat) {
                candidates.push({
                  url: u,
                  source: "network",
                  hintCategory: cat,
                  contentType: ct,
                  size: len,
                  pageUrl,
                  pageTitle: tabTitle
                });
              } else if (ct.includes("application/json") && (!len || len < 1_000_000)) {
                const text = await resp.text().catch(() => "");
                for (const found of extractUrlsFromScriptText(text)) {
                  const resolved = resolveUrl(found, u);
                  if (resolved) candidates.push({ url: resolved, source: "network", pageUrl, pageTitle: tabTitle });
                }
                for (const p2p of extractP2PAndCloudFromText(text, pageUrl)) {
                  candidates.push({ ...p2p, source: "network" });
                }
              }
            } catch {}
          });

          try {
            await tab.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 18000 });
            await tab.waitForTimeout(1500);
            tabTitle = (await tab.title().catch(() => "")) || mainTitle;
            await tab
              .evaluate(() => {
                document.querySelectorAll("video").forEach((v) => {
                  try {
                    v.muted = true;
                    v.play()?.catch?.(() => {});
                  } catch {}
                });
              })
              .catch(() => {});
            await tab.waitForTimeout(1500);
            const renderedHtml = await tab.content().catch(() => "");
            if (renderedHtml) {
              const ext = extractFromHtml(renderedHtml, tab.url() || pageUrl);
              if (ext.pageTitle) tabTitle = ext.pageTitle;
              for (const c of ext.candidates) {
                candidates.push({ ...c, pageUrl: tab.url() || pageUrl, pageTitle: tabTitle });
              }
            }
          } catch {
          } finally {
            await tab.close().catch(() => {});
          }
        }
      });
      await Promise.all(sniffWorkers);
    } catch {
      // Browser optional in hybrid mode
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
  }

  onProgress?.({
    stage: "finalize",
    message: signal?.aborted
      ? `已手动停止，正在整理已扫描 ${pagesCrawled} 页的资源...`
      : `全站扫描完成（共 ${pagesCrawled} 页），正在去重归类...`,
    percent: 94,
    foundSoFar: candidates.length,
    pagesCrawled,
    maxPages
  });

  const resources = mergeCandidates(candidates, mainFinalUrl);

  const byCategory: Record<ResourceCategory, number> = {
    image: 0,
    video: 0,
    audio: 0,
    torrent: 0,
    document: 0,
    archive: 0,
    font: 0,
    other: 0
  };
  const bySource: Partial<Record<ResourceSource, number>> = {};
  for (const r of resources) {
    byCategory[r.category]++;
    for (const s of r.sources) {
      bySource[s] = (bySource[s] || 0) + 1;
    }
  }

  const warnings: string[] = [];
  if (signal?.aborted) {
    warnings.push(`已提前停止扫描，当前展示已扫描 ${pagesCrawled} 个页面的全部去重资源。`);
  } else if (pagesCrawled >= maxPages && queue.length > 0) {
    warnings.push(`已达到本次上限（${maxPages} 页，站内仍有约 ${queue.length}+ 个待扫链接），如需更多可调高页数上限。`);
  }

  onProgress?.({
    stage: "done",
    message: `完成！共扫描 ${pagesCrawled} 个页面，发现 ${resources.length} 个去重资源`,
    percent: 100,
    foundSoFar: resources.length,
    pagesCrawled,
    maxPages
  });

  return {
    targetUrl,
    finalUrl: mainFinalUrl,
    pageTitle: mainTitle || targetUrl,
    resources,
    stats: {
      total: resources.length,
      byCategory,
      bySource,
      durationMs: Date.now() - startTime,
      pagesCrawled,
      engine: "site",
      proxyUsed: proxy
    },
    warnings
  };
}
