import { chromium, type BrowserContext, type Frame, type Page, type Response } from "playwright-core";
import type {
  CrawlOptions,
  CrawlProgressEvent,
  CrawlResult,
  ResourceCategory,
  ResourceSource
} from "../shared/types.js";
import {
  extractFromHtml,
  extractP2PAndCloudFromText,
  extractSubpageLinks,
  extractUrlsFromScriptText,
  mergeCandidates,
  resolveUrl,
  type RawCandidate
} from "./extractor.js";
import {
  DEFAULT_USER_AGENT,
  detectSystemProxy,
  findLocalBrowser,
  findLocalFfmpeg
} from "./proxy.js";

function isSniffableMime(mime: string, contentDisposition: string): ResourceCategory | null {
  const lower = mime.toLowerCase();
  if (lower.includes("bittorrent")) return "torrent";
  if (contentDisposition.toLowerCase().includes("attachment")) return "archive";
  if (lower.startsWith("image/")) return "image";
  if (lower.startsWith("video/") || lower.includes("mpegurl") || lower.includes("dash+xml")) return "video";
  if (lower.startsWith("audio/")) return "audio";
  if (lower.startsWith("font/") || lower.includes("font-woff") || lower.includes("truetype")) return "font";
  if (lower.includes("pdf") || lower.includes("epub") || lower.includes("msword") || lower.includes("officedocument")) {
    return "document";
  }
  if (
    lower.includes("zip") ||
    lower.includes("rar") ||
    lower.includes("7z") ||
    lower.includes("gzip") ||
    lower.includes("octet-stream") ||
    lower.includes("android.package")
  ) {
    return "archive";
  }
  return null;
}

function attachNetworkSniffer(
  page: Page,
  candidates: RawCandidate[],
  getPageUrl: () => string,
  getPageTitle: () => string | undefined,
  onHit: () => void,
  extraSource?: ResourceSource
) {
  page.on("response", async (resp: Response) => {
    try {
      const status = resp.status();
      if (status < 200 || status >= 400) return;
      const url = resp.url();
      if (!url.startsWith("http")) return;

      const headers = resp.headers();
      const ct = (headers["content-type"] || "").split(";")[0].trim();
      const cd = headers["content-disposition"] || "";
      const clHeader = headers["content-length"];
      const size = clHeader && /^\d+$/.test(clHeader) ? parseInt(clHeader, 10) : undefined;
      const pageUrl = getPageUrl();
      const pageTitle = getPageTitle();

      // Sniff disguised HLS playlists (#EXTM3U) even without .m3u8 extension
      const lowerUrl = url.toLowerCase();
      const mightBeHls =
        lowerUrl.includes(".m3u8") ||
        ct.toLowerCase().includes("mpegurl") ||
        ((!size || size < 512_000) &&
          (lowerUrl.includes("m3u8") ||
            lowerUrl.includes("hls") ||
            lowerUrl.includes("playlist") ||
            ct === "text/plain" ||
            ct === "application/octet-stream"));

      if (mightBeHls && (!size || size < 512_000)) {
        const bodyText = await resp.text().catch(() => "");
        if (bodyText.trimStart().startsWith("#EXTM3U")) {
          candidates.push({
            url,
            source: "network",
            hintCategory: "video",
            contentType: "application/vnd.apple.mpegurl",
            size: bodyText.length,
            isStream: true,
            pageUrl,
            pageTitle
          });
          if (extraSource) candidates.push({ url, source: extraSource, pageUrl, pageTitle });
          onHit();
          return;
        }
      }

      const cat = isSniffableMime(ct, cd);
      if (cat) {
        candidates.push({
          url,
          source: "network",
          hintCategory: cat,
          contentType: ct,
          size,
          pageUrl,
          pageTitle
        });
        if (extraSource) candidates.push({ url, source: extraSource, pageUrl, pageTitle });
        onHit();
      } else if (ct.includes("application/json")) {
        if (!size || size < 1_500_000) {
          const text = await resp.text().catch(() => "");
          let handledDash = false;
          if (text.includes('"dash"') && (text.includes('"baseUrl"') || text.includes('"base_url"'))) {
            try {
              const parsed = JSON.parse(text);
              const dash = parsed?.data?.dash || parsed?.result?.dash || parsed?.dash;
              if (dash && Array.isArray(dash.video) && dash.video.length > 0) {
                const audios: any[] = Array.isArray(dash.audio) ? dash.audio : [];
                const bestAudio = audios
                  .filter((a) => a?.baseUrl || a?.base_url || a?.backupUrl?.[0])
                  .sort((a, b) => (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0))[0];
                const bestAudioUrl: string | undefined =
                  bestAudio?.baseUrl || bestAudio?.base_url || bestAudio?.backupUrl?.[0];

                const byRes = new Map<string, any>();
                for (const v of dash.video) {
                  const vUrl = v?.baseUrl || v?.base_url || v?.backupUrl?.[0];
                  if (!vUrl) continue;
                  const resKey = `${Number(v.width) || 0}x${Number(v.height) || 0}`;
                  const prev = byRes.get(resKey);
                  const isAvc = String(v.codecs || "").toLowerCase().startsWith("avc");
                  const prevAvc = prev ? String(prev.codecs || "").toLowerCase().startsWith("avc") : false;
                  if (
                    !prev ||
                    (isAvc && !prevAvc) ||
                    (isAvc === prevAvc && (Number(v.bandwidth) || 0) > (Number(prev.bandwidth) || 0))
                  ) {
                    byRes.set(resKey, v);
                  }
                }
                const sorted = Array.from(byRes.values()).sort(
                  (a, b) => (Number(b.height) || 0) - (Number(a.height) || 0)
                );
                for (const v of sorted.slice(0, 3)) {
                  const vUrl = v.baseUrl || v.base_url || v.backupUrl?.[0];
                  candidates.push({
                    url: vUrl,
                    audioUrl: bestAudioUrl,
                    source: "network",
                    hintCategory: "video",
                    width: Number(v.width) || undefined,
                    height: Number(v.height) || undefined,
                    pageUrl,
                    pageTitle
                  });
                  onHit();
                }
                handledDash = true;
              }
            } catch {}
          }
          if (!handledDash) {
            for (const u of extractUrlsFromScriptText(text)) {
              const resolved = resolveUrl(u, url);
              if (resolved) {
                candidates.push({ url: resolved, source: "network", pageUrl });
                if (extraSource) candidates.push({ url: resolved, source: extraSource, pageUrl });
                onHit();
              }
            }
          }
          for (const p2p of extractP2PAndCloudFromText(text, pageUrl)) {
            candidates.push({ ...p2p, source: "network" });
            if (extraSource) candidates.push({ url: p2p.url, source: extraSource, pageUrl });
            onHit();
          }
        }
      }
    } catch {
      // Ignore response read errors
    }
  });
}

async function triggerMediaPlayback(page: Page): Promise<void> {
  const frames = page.frames();
  for (const frame of frames) {
    try {
      await frame.evaluate(() => {
        // 1. Try muted play() on all <video> elements
        document.querySelectorAll("video").forEach((v) => {
          try {
            v.muted = true;
            const p = v.play();
            if (p && typeof p.catch === "function") p.catch(() => {});
          } catch {}
        });
        // 2. Click common player overlay play buttons (non-navigating)
        const selectors = [
          ".vjs-big-play-button",
          ".plyr__control--overlaid",
          ".dplayer-play-icon",
          ".xgplayer-start",
          ".art-state",
          'button[aria-label*="play" i]',
          'button[title*="播放"]'
        ];
        for (const sel of selectors) {
          const btn = document.querySelector(sel) as HTMLElement | null;
          if (btn && btn.offsetParent !== null) {
            try {
              btn.click();
            } catch {}
          }
        }
      });
    } catch {
      // Cross-origin or detached frame
    }
  }
}

async function extractFromFrameRuntime(
  frame: Frame,
  isChildFrame: boolean,
  pageUrl: string
): Promise<RawCandidate[]> {
  try {
    const rawList = await frame.evaluate(() => {
      const found: Array<{
        url: string;
        source: "dom" | "css" | "shadow" | "iframe";
        hint?: "image" | "video" | "audio" | "font";
        width?: number;
        height?: number;
        alt?: string;
      }> = [];

      const seen = new Set<string>();
      const add = (
        url: string | null | undefined,
        source: "dom" | "css" | "shadow" | "iframe",
        hint?: "image" | "video" | "audio" | "font",
        width?: number,
        height?: number,
        alt?: string
      ) => {
        if (!url || seen.has(url)) return;
        seen.add(url);
        found.push({ url, source, hint, width, height, alt });
      };

      const walkRoot = (root: Document | ShadowRoot, inShadow: boolean) => {
        const srcTag: "dom" | "shadow" = inShadow ? "shadow" : "dom";

        root.querySelectorAll("img").forEach((img) => {
          const el = img as HTMLImageElement;
          const u = el.currentSrc || el.src;
          add(
            u,
            srcTag,
            "image",
            el.naturalWidth || undefined,
            el.naturalHeight || undefined,
            el.alt || el.title || undefined
          );
        });

        root.querySelectorAll("video").forEach((v) => {
          const el = v as HTMLVideoElement;
          add(el.currentSrc || el.src, srcTag, "video", el.videoWidth || undefined, el.videoHeight || undefined);
          if (el.poster) add(el.poster, srcTag, "image");
        });

        root.querySelectorAll("audio").forEach((a) => {
          const el = a as HTMLAudioElement;
          add(el.currentSrc || el.src, srcTag, "audio");
        });

        const allEls = root.querySelectorAll("*");
        const limit = Math.min(allEls.length, 3000);
        for (let i = 0; i < limit; i++) {
          const el = allEls[i] as HTMLElement;
          if (el.shadowRoot) {
            walkRoot(el.shadowRoot, true);
          }
          const bg = window.getComputedStyle(el).backgroundImage;
          if (bg && bg !== "none" && bg.includes("url(")) {
            const matches = bg.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi);
            for (const m of matches) {
              if (m[2]) add(m[2], inShadow ? "shadow" : "css", "image");
            }
          }
        }
      };

      walkRoot(document, false);
      return found;
    });

    const baseUrl = frame.url();
    const out: RawCandidate[] = [];
    for (const item of rawList) {
      const resolved = resolveUrl(item.url, baseUrl);
      if (resolved) {
        out.push({
          url: resolved,
          source: isChildFrame ? "iframe" : item.source,
          hintCategory: item.hint,
          width: item.width,
          height: item.height,
          alt: item.alt,
          pageUrl
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function crawlSingleSubpageDeep(
  context: BrowserContext,
  subUrl: string,
  candidates: RawCandidate[],
  onHit: () => void
): Promise<boolean> {
  const page = await context.newPage();
  let currentUrl = subUrl;
  let currentTitle: string | undefined;
  const startIdx = candidates.length;
  attachNetworkSniffer(page, candidates, () => currentUrl, () => currentTitle, onHit, "subpage");

  try {
    await page.goto(subUrl, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
    currentUrl = page.url() || subUrl;
    currentTitle = (await page.title().catch(() => "")).trim() || undefined;
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
    await triggerMediaPlayback(page);
    await page.waitForTimeout(1500);

    const html = await page.content().catch(() => "");
    if (html) {
      const { pageTitle: parsedTitle, candidates: htmlCands } = extractFromHtml(html, currentUrl);
      if (!currentTitle && parsedTitle) currentTitle = parsedTitle;
      for (const c of htmlCands) {
        candidates.push({ ...c, pageUrl: currentUrl, pageTitle: currentTitle });
        candidates.push({ url: c.url, source: "subpage", pageUrl: currentUrl, pageTitle: currentTitle });
      }
    }

    const frames = page.frames();
    for (let i = 0; i < frames.length; i++) {
      const fc = await extractFromFrameRuntime(frames[i], i > 0, currentUrl);
      for (const c of fc) {
        candidates.push({ ...c, pageTitle: currentTitle });
        candidates.push({ url: c.url, source: "subpage", pageUrl: currentUrl, pageTitle: currentTitle });
      }
    }

    // Backfill pageTitle onto any network candidates sniffed before title settled
    if (currentTitle) {
      for (let i = startIdx; i < candidates.length; i++) {
        if (!candidates[i].pageTitle) candidates[i].pageTitle = currentTitle;
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    await page.close().catch(() => {});
  }
}

export async function crawlDeep(
  targetUrl: string,
  onProgress?: (ev: CrawlProgressEvent) => void,
  options?: CrawlOptions
): Promise<CrawlResult> {
  const startedAt = Date.now();
  const warnings: string[] = [];
  const proxyUsed = detectSystemProxy();
  const browserBin = findLocalBrowser();
  const ffmpegAvailable = Boolean(findLocalFfmpeg());

  if (!browserBin) {
    throw new Error("未在本机检测到 Chrome 或 Edge 浏览器，无法启动深度渲染模式。");
  }

  onProgress?.({
    stage: "browser",
    message: `正在启动本机 ${browserBin.name}（隐身反检测模式）...`,
    percent: 8
  });

  const browser = await chromium.launch({
    executablePath: browserBin.executablePath,
    headless: true,
    proxy: proxyUsed ? { server: proxyUsed } : undefined,
    args: [
      "--disable-blink-features=AutomationControlled",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu"
    ]
  });

  const candidates: RawCandidate[] = [];
  let sniffCount = 0;
  let pagesCrawled = 1;

  try {
    const context = await browser.newContext({
      userAgent: DEFAULT_USER_AGENT,
      viewport: { width: 1440, height: 900 },
      locale: "zh-CN",
      ignoreHTTPSErrors: true
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
      Object.defineProperty(navigator, "languages", { get: () => ["zh-CN", "zh", "en-US", "en"] });
    });

    const page = await context.newPage();
    let mainFinalUrl = targetUrl;
    let mainTitle: string | undefined;
    attachNetworkSniffer(page, candidates, () => mainFinalUrl, () => mainTitle, () => {
      sniffCount++;
    });

    onProgress?.({
      stage: "fetch",
      message: "正在加载目标网页并实时嗅探网络流量与 HLS 流媒体...",
      percent: 22
    });

    await page
      .goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30000 })
      .catch((err) => {
        warnings.push(`页面加载未完全就绪，已继续提取已加载内容：${String(err.message || err)}`);
      });

    mainFinalUrl = page.url() || targetUrl;
    await page.waitForLoadState("load", { timeout: 8000 }).catch(() => {});
    // Give client-side JS redirects (e.g. Bilibili anti-bot check) a moment to settle
    await page.waitForTimeout(1500);
    await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});

    onProgress?.({
      stage: "scroll",
      message: "正在自动滚动触发懒加载，并尝试唤醒页面视频播放器...",
      percent: 42,
      foundSoFar: sniffCount
    });

    const doAutoScroll = async () => {
      await page.evaluate(async () => {
        const step = Math.max(window.innerHeight * 0.85, 600);
        let scrolled = 0;
        const maxSteps = 10;
        for (let i = 0; i < maxSteps; i++) {
          const docHeight = document.body?.scrollHeight || document.documentElement?.scrollHeight || 0;
          if (scrolled + window.innerHeight >= docHeight) break;
          scrolled += step;
          window.scrollTo(0, scrolled);
          await new Promise((r) => setTimeout(r, 320));
        }
        window.scrollTo(0, 0);
      });
    };

    try {
      await doAutoScroll();
    } catch {
      // Page navigated mid-scroll (SPA / JS redirect) — wait for new document and retry once
      await page.waitForLoadState("domcontentloaded", { timeout: 8000 }).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
      await doAutoScroll().catch(() => {});
    }

    // Trigger video playback to surface lazy m3u8 / mp4 streams
    await triggerMediaPlayback(page).catch(() => {});
    await page.waitForTimeout(1800);
    await page.waitForLoadState("networkidle", { timeout: 3500 }).catch(() => {});

    onProgress?.({
      stage: "extract",
      message: "正在提取渲染后 DOM、Shadow DOM、iframe、种子/磁力与计算样式...",
      percent: 58,
      foundSoFar: sniffCount
    });

    let html = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        mainFinalUrl = page.url() || targetUrl;
        html = await page.content();
        break;
      } catch {
        await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(600);
      }
    }
    const { pageTitle, candidates: htmlCandidates } = extractFromHtml(html, mainFinalUrl);
    mainTitle = pageTitle;
    for (const c of candidates) {
      if (!c.pageTitle) c.pageTitle = pageTitle;
    }
    candidates.push(...htmlCandidates);

    // Extract Bilibili / DASH player manifest directly from live JS window.__playinfo__
    try {
      const playinfo = await page.evaluate(() => {
        const pi = (window as any).__playinfo__;
        if (!pi) return null;
        const data = pi.data || pi;
        const dash = data?.dash;
        if (!dash || !Array.isArray(dash.video)) return null;
        return {
          video: dash.video.map((v: any) => ({
            url: v.baseUrl || v.base_url || v.backupUrl?.[0],
            width: Number(v.width) || 0,
            height: Number(v.height) || 0,
            bandwidth: Number(v.bandwidth) || 0,
            codecs: String(v.codecs || "")
          })),
          audio: Array.isArray(dash.audio)
            ? dash.audio.map((a: any) => ({
                url: a.baseUrl || a.base_url || a.backupUrl?.[0],
                bandwidth: Number(a.bandwidth) || 0
              }))
            : []
        };
      });
      if (playinfo && playinfo.video.length > 0) {
        const bestAudio = playinfo.audio
          .filter((a: any) => a.url)
          .sort((a: any, b: any) => b.bandwidth - a.bandwidth)[0];
        const byRes = new Map<string, any>();
        for (const v of playinfo.video) {
          if (!v.url) continue;
          const resKey = `${v.width}x${v.height}`;
          const prev = byRes.get(resKey);
          const isAvc = v.codecs.toLowerCase().startsWith("avc");
          const prevAvc = prev ? prev.codecs.toLowerCase().startsWith("avc") : false;
          if (!prev || (isAvc && !prevAvc) || (isAvc === prevAvc && v.bandwidth > prev.bandwidth)) {
            byRes.set(resKey, v);
          }
        }
        const sorted = Array.from(byRes.values()).sort((a, b) => (b.height || 0) - (a.height || 0));
        for (const v of sorted.slice(0, 3)) {
          candidates.push({
            url: v.url,
            audioUrl: bestAudio?.url,
            source: "script",
            hintCategory: "video",
            width: v.width || undefined,
            height: v.height || undefined,
            pageUrl: mainFinalUrl,
            pageTitle: mainTitle
          });
        }
      }
    } catch {}

    const frames = page.frames();
    for (let i = 0; i < frames.length; i++) {
      const frameCandidates = await extractFromFrameRuntime(frames[i], i > 0, mainFinalUrl);
      candidates.push(...frameCandidates);
    }

    // Optional same-site subpage following (2 concurrent tabs in same stealth context)
    if (options?.followSubpages) {
      const maxSub = Math.max(1, Math.min(30, Number(options.maxSubpages) || 8));
      const subLinks = extractSubpageLinks(html, mainFinalUrl, maxSub);
      if (subLinks.length > 0) {
        let doneSub = 0;
        onProgress?.({
          stage: "subpages",
          message: `正在深度跟进同站子页 (0/${subLinks.length})...`,
          percent: 62,
          foundSoFar: candidates.length
        });

        let subIdx = 0;
        const workers = Array.from({ length: Math.min(2, subLinks.length) }, async () => {
          while (subIdx < subLinks.length) {
            const subUrl = subLinks[subIdx++];
            const ok = await crawlSingleSubpageDeep(context, subUrl, candidates, () => {
              sniffCount++;
            });
            if (ok) pagesCrawled++;
            doneSub++;
            const pct = 62 + Math.round((doneSub / subLinks.length) * 32);
            onProgress?.({
              stage: "subpages",
              message: `正在深度跟进同站子页 (${doneSub}/${subLinks.length})...`,
              percent: pct,
              foundSoFar: candidates.length
            });
          }
        });
        await Promise.all(workers);
      } else {
        warnings.push("未在当前页发现可跟进的同站内容子页。");
      }
    }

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

    onProgress?.({
      stage: "done",
      message: `深度嗅探完成（共扫描 ${pagesCrawled} 页），发现 ${resources.length} 个资源`,
      percent: 100,
      foundSoFar: resources.length
    });

    return {
      targetUrl,
      finalUrl: mainFinalUrl,
      pageTitle,
      resources,
      stats: {
        total: resources.length,
        byCategory,
        bySource,
        durationMs: Date.now() - startedAt,
        engine: "deep",
        proxyUsed,
        browserUsed: browserBin.name,
        pagesCrawled,
        ffmpegAvailable
      },
      warnings
    };
  } finally {
    await browser.close().catch(() => {});
  }
}
