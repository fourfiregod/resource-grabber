import * as cheerio from "cheerio";
import { fetch } from "undici";
import type {
  CrawlOptions,
  CrawlProgressEvent,
  CrawlResult,
  ResourceCategory,
  ResourceItem,
  ResourceSource
} from "../shared/types.js";
import {
  extractFromHtml,
  extractSubpageLinks,
  extractUrlsFromCss,
  mergeCandidates,
  resolveUrl,
  type RawCandidate
} from "./extractor.js";
import {
  buildBrowserHeaders,
  detectSystemProxy,
  findLocalFfmpeg,
  getHttpDispatcher
} from "./proxy.js";

function decodeHtmlBuffer(buf: ArrayBuffer, contentType: string): string {
  const ctCharset = (contentType.match(/charset=([^;\s]+)/i) || [])[1]?.toLowerCase();
  const latinPreview = new TextDecoder("latin1").decode(buf.slice(0, 4096));
  const metaCharset = (
    latinPreview.match(/<meta[^>]+charset=["']?([a-zA-Z0-9_-]+)/i) || []
  )[1]?.toLowerCase();

  const charset = ctCharset || metaCharset || "utf-8";
  try {
    if (charset === "gb2312" || charset === "gbk" || charset === "gb18030") {
      return new TextDecoder("gb18030").decode(buf);
    }
    return new TextDecoder(charset).decode(buf);
  } catch {
    return new TextDecoder("utf-8").decode(buf);
  }
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      try {
        await worker(current);
      } catch {
        // Ignore per-item errors
      }
    }
  });
  await Promise.all(runners);
}

export async function crawlFast(
  targetUrl: string,
  onProgress?: (ev: CrawlProgressEvent) => void,
  options?: CrawlOptions
): Promise<CrawlResult> {
  const startedAt = Date.now();
  const warnings: string[] = [];
  const proxyUsed = detectSystemProxy();
  const dispatcher = getHttpDispatcher();
  const ffmpegAvailable = Boolean(findLocalFfmpeg());

  onProgress?.({
    stage: "fetch",
    message: proxyUsed
      ? `正在通过系统代理 (${proxyUsed}) 请求目标网页...`
      : "正在请求目标网页...",
    percent: 12
  });

  const resp = await fetch(targetUrl, {
    dispatcher,
    redirect: "follow",
    headers: {
      ...buildBrowserHeaders(),
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    },
    signal: AbortSignal.timeout(25000)
  });

  if (!resp.ok) {
    throw new Error(`目标网页返回 HTTP ${resp.status} (${resp.statusText})`);
  }

  const finalUrl = resp.url || targetUrl;
  const contentType = resp.headers.get("content-type") || "";
  const rawBuf = await resp.arrayBuffer();
  const html = decodeHtmlBuffer(rawBuf, contentType);

  onProgress?.({
    stage: "extract",
    message: "正在深度解析 HTML、懒加载属性、CSS、内嵌脚本与种子/磁力链接...",
    percent: 32
  });

  const { pageTitle, candidates } = extractFromHtml(html, finalUrl);
  let pagesCrawled = 1;

  // External CSS stylesheets (up to 8)
  const $ = cheerio.load(html);
  const cssUrls: string[] = [];
  $('link[rel="stylesheet"][href]').each((_, el) => {
    const href = $(el).attr("href");
    if (href) {
      const resolved = resolveUrl(href, finalUrl);
      if (resolved && resolved.startsWith("http") && !cssUrls.includes(resolved)) cssUrls.push(resolved);
    }
  });

  if (cssUrls.length > 0) {
    onProgress?.({
      stage: "extract",
      message: `正在解析 ${Math.min(cssUrls.length, 8)} 个外部样式表中的图片与字体...`,
      percent: 45,
      foundSoFar: candidates.length
    });
    const limitedCss = cssUrls.slice(0, 8);
    await runPool(limitedCss, 4, async (cssUrl) => {
      const cssResp = await fetch(cssUrl, {
        dispatcher,
        headers: buildBrowserHeaders(finalUrl),
        signal: AbortSignal.timeout(8000)
      });
      if (!cssResp.ok) return;
      const text = await cssResp.text();
      for (const raw of extractUrlsFromCss(text)) {
        const resolved = resolveUrl(raw, cssUrl);
        if (resolved) {
          candidates.push({ url: resolved, source: "css", pageUrl: finalUrl });
        }
      }
    });
  }

  // Optional same-site subpage following
  if (options?.followSubpages) {
    const maxSub = Math.max(1, Math.min(30, Number(options.maxSubpages) || 8));
    const subLinks = extractSubpageLinks(html, finalUrl, maxSub);
    if (subLinks.length > 0) {
      let doneSub = 0;
      onProgress?.({
        stage: "subpages",
        message: `正在跟进同站子页 (0/${subLinks.length})...`,
        percent: 52,
        foundSoFar: candidates.length
      });
      await runPool(subLinks, 4, async (subUrl) => {
        try {
          const subResp = await fetch(subUrl, {
            dispatcher,
            redirect: "follow",
            headers: {
              ...buildBrowserHeaders(finalUrl),
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
            },
            signal: AbortSignal.timeout(12000)
          });
          if (!subResp.ok) return;
          const subCt = subResp.headers.get("content-type") || "";
          if (!subCt.includes("html") && !subCt.includes("xml") && subCt !== "") return;
          const subFinal = subResp.url || subUrl;
          const subHtml = decodeHtmlBuffer(await subResp.arrayBuffer(), subCt);
          const subExtracted = extractFromHtml(subHtml, subFinal);
          for (const c of subExtracted.candidates) {
            candidates.push({ ...c, pageUrl: subFinal, pageTitle: c.pageTitle || subExtracted.pageTitle });
            candidates.push({ url: c.url, source: "subpage", pageUrl: subFinal, pageTitle: subExtracted.pageTitle });
          }
          pagesCrawled++;
        } finally {
          doneSub++;
          const pct = 52 + Math.round((doneSub / subLinks.length) * 26);
          onProgress?.({
            stage: "subpages",
            message: `正在跟进同站子页 (${doneSub}/${subLinks.length})...`,
            percent: pct,
            foundSoFar: candidates.length
          });
        }
      });
    } else {
      warnings.push("未在当前页发现可跟进的同站内容子页。");
    }
  }

  const resources = mergeCandidates(candidates, finalUrl);

  // Lightweight HEAD probe for first 35 HTTP resources without size
  const toProbe = resources
    .filter((r) => r.protocol === "http" && !r.size && !r.isStream)
    .slice(0, 35);

  if (toProbe.length > 0) {
    onProgress?.({
      stage: "probe",
      message: `正在并发探测文件大小与真实类型 (0/${toProbe.length})...`,
      percent: 82,
      foundSoFar: resources.length
    });
    await runPool(toProbe, 8, async (item: ResourceItem) => {
      const headResp = await fetch(item.url, {
        method: "HEAD",
        dispatcher,
        redirect: "follow",
        headers: buildBrowserHeaders(item.referer || finalUrl),
        signal: AbortSignal.timeout(3000)
      });
      if (headResp.ok) {
        const cl = headResp.headers.get("content-length");
        const ct = headResp.headers.get("content-type");
        if (cl && /^\d+$/.test(cl)) item.size = parseInt(cl, 10);
        if (ct) item.contentType = ct.split(";")[0].trim();
      }
    });
  }

  if (resources.length === 0) {
    warnings.push("极速模式未提取到资源，目标网页可能是纯 JS 动态渲染（SPA），建议切换到「深度嗅探」模式重试。");
  }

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
    message: `抓取完成（共扫描 ${pagesCrawled} 页），发现 ${resources.length} 个资源`,
    percent: 100,
    foundSoFar: resources.length
  });

  return {
    targetUrl,
    finalUrl,
    pageTitle,
    resources,
    stats: {
      total: resources.length,
      byCategory,
      bySource,
      durationMs: Date.now() - startedAt,
      engine: "fast",
      proxyUsed,
      pagesCrawled,
      ffmpegAvailable
    },
    warnings
  };
}
