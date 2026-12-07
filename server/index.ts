import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import type { CrawlMode, CrawlOptions, CrawlProgressEvent } from "../shared/types.js";
import { crawlFast } from "./crawler-fast.js";
import { crawlDeep } from "./crawler-deep.js";
import { crawlSite } from "./crawler-site.js";
import {
  proxyHlsAsset,
  streamDashAsMp4,
  streamHlsAsMp4,
  streamHlsThumbnail,
  streamSingleResource,
  streamZipResources,
  type ZipItemRequest
} from "./download.js";
import { detectSystemProxy, findLocalBrowser, findLocalFfmpeg } from "./proxy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = Fastify({ logger: false, bodyLimit: 10 * 1024 * 1024 });

await app.register(cors, { origin: true });

function validateTargetUrl(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) throw new Error("请输入目标网址");
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withProto);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("仅支持 http:// 或 https:// 网址");
  }
  return parsed.toString();
}

const activeCrawls = new Map<string, AbortController>();

function parseCrawlOptions(followRaw: unknown, maxRaw: unknown, maxPagesRaw?: unknown): CrawlOptions {
  const followSubpages =
    followRaw === true || followRaw === "true" || followRaw === "1" || followRaw === 1;
  const maxNum = Number(maxRaw);
  const maxSubpages = Number.isFinite(maxNum) ? Math.max(1, Math.min(30, Math.round(maxNum))) : 8;
  const maxPagesNum = Number(maxPagesRaw);
  const maxPages = Number.isFinite(maxPagesNum) ? Math.max(5, Math.min(300, Math.round(maxPagesNum))) : 50;
  return { followSubpages, maxSubpages, maxPages };
}

async function runCrawlByMode(
  targetUrl: string,
  modeRaw: string | undefined,
  options: CrawlOptions,
  signal?: AbortSignal,
  onProgress?: (ev: CrawlProgressEvent) => void
) {
  if (modeRaw === "site") {
    return crawlSite(targetUrl, { maxPages: options.maxPages, signal }, onProgress);
  }
  if (modeRaw === "fast") {
    return crawlFast(targetUrl, onProgress, options);
  }
  // Default / "single" / "deep": surgical single-URL deep sniff (falls back to fast HTTP if no local browser)
  const hasBrowser = Boolean(findLocalBrowser());
  const singleOpts: CrawlOptions = { followSubpages: false, maxSubpages: 1 };
  const result = hasBrowser
    ? await crawlDeep(targetUrl, onProgress, singleOpts)
    : await crawlFast(targetUrl, onProgress, singleOpts);
  return { ...result, mode: "single" as CrawlMode };
}

app.get("/api/health", async () => {
  const browser = findLocalBrowser();
  const proxy = detectSystemProxy();
  const ffmpeg = findLocalFfmpeg();
  return {
    ok: true,
    proxy,
    browser: browser ? browser.name : null,
    ffmpeg: Boolean(ffmpeg)
  };
});

// Graceful stop endpoint for active site crawl (returns partial results cleanly)
app.post<{ Body: { crawlId?: string } }>("/api/crawl-stop", async (request) => {
  const id = request.body?.crawlId;
  if (id && activeCrawls.has(id)) {
    activeCrawls.get(id)!.abort();
    return { ok: true, stopped: true };
  }
  return { ok: true, stopped: false };
});

// SSE streaming crawl endpoint (live progress + final result)
app.get<{
  Querystring: {
    url?: string;
    mode?: string;
    crawlId?: string;
    followSubpages?: string;
    maxSubpages?: string;
    maxPages?: string;
  };
}>("/api/crawl-stream", async (request, reply) => {
  reply.hijack();
  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive"
  });

  const sendEvent = (event: string, data: unknown) => {
    if (!reply.raw.writableEnded) {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };

  const crawlId = request.query.crawlId || "";
  const ac = new AbortController();
  if (crawlId) activeCrawls.set(crawlId, ac);
  reply.raw.on("close", () => ac.abort());

  try {
    const targetUrl = validateTargetUrl(request.query.url || "");
    const options = parseCrawlOptions(
      request.query.followSubpages,
      request.query.maxSubpages,
      request.query.maxPages
    );

    const onProgress = (ev: CrawlProgressEvent) => {
      sendEvent("progress", ev);
    };

    const result = await runCrawlByMode(targetUrl, request.query.mode, options, ac.signal, onProgress);
    sendEvent("result", result);
  } catch (err) {
    sendEvent("crawl-error", {
      message: String((err as Error)?.message || err)
    });
  } finally {
    if (crawlId) activeCrawls.delete(crawlId);
    if (!reply.raw.writableEnded) {
      reply.raw.end();
    }
  }
});

// Direct JSON crawl endpoint
app.post<{
  Body: {
    url?: string;
    mode?: CrawlMode;
    followSubpages?: boolean;
    maxSubpages?: number;
    maxPages?: number;
  };
}>("/api/crawl", async (request, reply) => {
  try {
    const targetUrl = validateTargetUrl(request.body?.url || "");
    const options = parseCrawlOptions(
      request.body?.followSubpages,
      request.body?.maxSubpages,
      request.body?.maxPages
    );
    return await runCrawlByMode(targetUrl, request.body?.mode, options);
  } catch (err) {
    reply.code(400).send({ error: String((err as Error)?.message || err) });
  }
});

// Inline image preview proxy (bypasses hotlink Referer checks)
app.get<{ Querystring: { url?: string; referer?: string } }>(
  "/api/preview",
  async (request, reply) => {
    const { url, referer } = request.query;
    if (!url) return reply.code(400).send({ error: "Missing url" });
    try {
      await streamSingleResource(reply, url, "preview", referer, true);
    } catch (err) {
      if (!reply.sent) {
        reply.code(502).send({ error: String((err as Error)?.message || err) });
      }
    }
  }
);

// Single file streaming proxy download
app.get<{ Querystring: { url?: string; filename?: string; referer?: string } }>(
  "/api/download",
  async (request, reply) => {
    const { url, filename, referer } = request.query;
    if (!url) return reply.code(400).send({ error: "Missing url" });
    try {
      await streamSingleResource(reply, url, filename || "resource.bin", referer, false);
    } catch (err) {
      if (!reply.sent) {
        reply.code(502).send({ error: String((err as Error)?.message || err) });
      }
    }
  }
);

// Loopback HLS proxy so ffmpeg fetches playlists & segments via undici + system proxy + Referer
app.get<{ Querystring: { url?: string; referer?: string } }>(
  "/api/hls-proxy",
  async (request, reply) => {
    const { url, referer } = request.query;
    if (!url || !/^https?:\/\//i.test(url)) {
      return reply.code(400).send({ error: "Missing or invalid url" });
    }
    const localOrigin = `http://127.0.0.1:${Number(process.env.PORT || 18642)}`;
    try {
      await proxyHlsAsset(reply, url, localOrigin, referer);
    } catch (err) {
      if (!reply.sent) {
        reply.code(502).send({ error: String((err as Error)?.message || err) });
      }
    }
  }
);

// HLS video thumbnail frame (480px JPEG via local ffmpeg + loopback HLS proxy)
app.get<{ Querystring: { url?: string; referer?: string } }>(
  "/api/hls-thumb",
  async (request, reply) => {
    const { url, referer } = request.query;
    if (!url || !/^https?:\/\//i.test(url)) {
      return reply.code(400).send({ error: "Missing or invalid url" });
    }
    const localOrigin = `http://127.0.0.1:${Number(process.env.PORT || 18642)}`;
    try {
      await streamHlsThumbnail(reply, url, localOrigin, referer);
    } catch (err) {
      if (!reply.sent) {
        reply.code(502).send({ error: String((err as Error)?.message || err) });
      }
    }
  }
);

// HLS / DASH stream lossless remux to MP4 via local ffmpeg
app.get<{ Querystring: { url?: string; filename?: string; referer?: string } }>(
  "/api/download-hls",
  async (request, reply) => {
    const { url, filename, referer } = request.query;
    if (!url) return reply.code(400).send({ error: "Missing url" });
    const localOrigin = `http://127.0.0.1:${Number(process.env.PORT || 18642)}`;
    try {
      await streamHlsAsMp4(reply, url, filename || "video.mp4", localOrigin, referer);
    } catch (err) {
      if (!reply.sent) {
        reply.code(502).send({ error: String((err as Error)?.message || err) });
      }
    }
  }
);

// DASH video + audio lossless mux to MP4 (e.g. Bilibili m4s)
app.get<{ Querystring: { videoUrl?: string; audioUrl?: string; filename?: string; referer?: string; inline?: string } }>(
  "/api/download-dash",
  async (request, reply) => {
    const { videoUrl, audioUrl, filename, referer, inline } = request.query;
    if (!videoUrl || !audioUrl) {
      return reply.code(400).send({ error: "Missing videoUrl or audioUrl" });
    }
    const localOrigin = `http://127.0.0.1:${Number(process.env.PORT || 18642)}`;
    try {
      await streamDashAsMp4(
        reply,
        videoUrl,
        audioUrl,
        filename || "video.mp4",
        localOrigin,
        referer,
        inline === "1"
      );
    } catch (err) {
      if (!reply.sent) {
        reply.code(502).send({ error: String((err as Error)?.message || err) });
      }
    }
  }
);

// Batch ZIP streaming download
app.post<{ Body: { items?: ZipItemRequest[]; zipName?: string } }>(
  "/api/download-zip",
  async (request, reply) => {
    const items = request.body?.items;
    if (!Array.isArray(items) || items.length === 0) {
      return reply.code(400).send({ error: "请至少选择一个资源" });
    }
    const zipName = request.body?.zipName || `resources-${Date.now()}.zip`;
    await streamZipResources(reply, items, zipName);
  }
);

// Serve built frontend in production
const webDistCandidates = [
  path.resolve(__dirname, "../../web"),
  path.resolve(__dirname, "../dist/web"),
  path.resolve(process.cwd(), "dist/web")
];
const webDist = webDistCandidates.find((p) => fs.existsSync(path.join(p, "index.html")));

if (webDist) {
  await app.register(fastifyStatic, {
    root: webDist,
    prefix: "/"
  });
  app.setNotFoundHandler((_req, reply) => {
    reply.sendFile("index.html");
  });
}

const port = Number(process.env.PORT || 18642);
await app.listen({ port, host: "127.0.0.1" });
const proxy = detectSystemProxy();
const browser = findLocalBrowser();
const ffmpeg = findLocalFfmpeg();
console.log(`[Resource Grabber] 服务已启动: http://127.0.0.1:${port}`);
console.log(
  `[Resource Grabber] 浏览器: ${browser ? browser.name : "未检测"} | ffmpeg: ${ffmpeg ? "已就绪" : "未安装"} | 系统代理: ${proxy || "直连"}`
);
