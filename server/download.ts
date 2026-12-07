import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import type { FastifyReply } from "fastify";
import archiver from "archiver";
import { fetch } from "undici";
import {
  buildBrowserHeaders,
  DEFAULT_USER_AGENT,
  detectSystemProxy,
  findLocalFfmpeg,
  getHttpDispatcher
} from "./proxy.js";

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return cleaned || "download.bin";
}

function encodeContentDisposition(filename: string): string {
  const safe = sanitizeFilename(filename);
  const ascii = safe.replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(safe);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// Learned per-host transport preferences:
// - directPreferredHosts: domestic CDNs that block overseas proxy IPs
// - noRefererHosts: CDNs whose iframe players use noreferrer and reject third-party Referer
const directPreferredHosts = new Set<string>();
const noRefererHosts = new Set<string>();

function getHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

async function fetchWithSmartProxy(
  url: string,
  referer?: string,
  timeoutMs = 30000
): Promise<Awaited<ReturnType<typeof fetch>>> {
  const dispatcher = getHttpDispatcher();
  const host = getHost(url);
  const preferDirect = !dispatcher || Boolean(host && directPreferredHosts.has(host));
  const preferNoRef = !referer || Boolean(host && noRefererHosts.has(host));

  const tryFetch = (useProxy: boolean, useReferer: boolean) =>
    fetch(url, {
      dispatcher: useProxy ? dispatcher : undefined,
      redirect: "follow",
      headers: buildBrowserHeaders(useReferer ? referer : undefined),
      signal: AbortSignal.timeout(timeoutMs)
    });

  // Build ordered attempts: preferred combo first, then fallbacks (flip proxy, strip referer)
  const attempts: Array<{ useProxy: boolean; useReferer: boolean }> = [];
  const addAttempt = (useProxy: boolean, useReferer: boolean) => {
    if (useProxy && !dispatcher) return;
    if (useReferer && !referer) return;
    if (!attempts.some((a) => a.useProxy === useProxy && a.useReferer === useReferer)) {
      attempts.push({ useProxy, useReferer });
    }
  };

  addAttempt(!preferDirect, !preferNoRef);
  addAttempt(preferDirect, !preferNoRef);
  addAttempt(!preferDirect, false);
  addAttempt(preferDirect, false);

  let lastResp: Awaited<ReturnType<typeof fetch>> | null = null;
  let lastErr: unknown = null;

  for (const attempt of attempts) {
    try {
      const resp = await tryFetch(attempt.useProxy, attempt.useReferer);
      if (resp.ok) {
        if (host) {
          if (!attempt.useProxy && dispatcher) directPreferredHosts.add(host);
          else if (attempt.useProxy) directPreferredHosts.delete(host);
          if (!attempt.useReferer && referer) noRefererHosts.add(host);
        }
        return resp;
      }
      lastResp = resp;
      if (![403, 404, 451, 502, 503].includes(resp.status)) {
        return resp;
      }
    } catch (err) {
      lastErr = err;
    }
  }

  if (lastResp) return lastResp;
  throw lastErr || new Error("Fetch failed");
}

function decodeDataUri(dataUri: string): { mime: string; buffer: Buffer } | null {
  const match = dataUri.match(/^data:([^;,]*)(;base64)?,(.*)$/s);
  if (!match) return null;
  const mime = match[1] || "application/octet-stream";
  const isBase64 = Boolean(match[2]);
  const payload = match[3] || "";
  const buffer = isBase64
    ? Buffer.from(payload, "base64")
    : Buffer.from(decodeURIComponent(payload), "utf8");
  return { mime, buffer };
}

export async function streamSingleResource(
  reply: FastifyReply,
  url: string,
  filename: string,
  referer?: string,
  inlinePreview = false
): Promise<void> {
  if (url.startsWith("data:")) {
    const decoded = decodeDataUri(url);
    if (!decoded) {
      reply.code(400).send({ error: "Invalid data URI" });
      return;
    }
    reply.header("Content-Type", decoded.mime);
    if (!inlinePreview) {
      reply.header("Content-Disposition", encodeContentDisposition(filename));
    }
    reply.send(decoded.buffer);
    return;
  }

  const resp = await fetchWithSmartProxy(url, referer, inlinePreview ? 15000 : 120000);

  if (!resp.ok || !resp.body) {
    reply.code(resp.status || 502).send({
      error: `源站返回 HTTP ${resp.status}`
    });
    return;
  }

  const contentType = resp.headers.get("content-type") || "application/octet-stream";
  const contentLength = resp.headers.get("content-length");

  reply.header("Content-Type", contentType);
  if (contentLength) {
    reply.header("Content-Length", contentLength);
  }
  if (inlinePreview) {
    reply.header("Cache-Control", "public, max-age=300");
  } else {
    reply.header("Content-Disposition", encodeContentDisposition(filename));
  }

  const nodeStream = Readable.fromWeb(resp.body as unknown as import("node:stream/web").ReadableStream);
  await reply.send(nodeStream);
}

/**
 * Losslessly remux an HLS (.m3u8) / DASH (.mpd) stream into a playable fragmented MP4
 * using local ffmpeg (-c copy), streaming directly to the HTTP response.
 */
function rewriteM3u8Manifest(
  text: string,
  baseUrl: string,
  proxyBase: string,
  referer?: string
): string {
  const toProxy = (rawUri: string): string => {
    try {
      const abs = new URL(rawUri.trim(), baseUrl).href;
      const p = new URLSearchParams();
      if (referer) p.set("referer", referer);
      p.set("url", abs);
      return `${proxyBase}?${p.toString()}`;
    } catch {
      return rawUri;
    }
  };

  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        // Rewrite URI="..." in #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, etc.
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${toProxy(uri)}"`);
      }
      return toProxy(trimmed);
    })
    .join("\n");
}

export async function proxyHlsAsset(
  reply: FastifyReply,
  url: string,
  localOrigin: string,
  referer?: string
): Promise<void> {
  const resp = await fetchWithSmartProxy(url, referer, 30000);

  if (!resp.ok || !resp.body) {
    reply.code(resp.status || 502).send({ error: `上游 HLS 资源返回 HTTP ${resp.status}` });
    return;
  }

  const ct = (resp.headers.get("content-type") || "").toLowerCase();
  const finalUrl = resp.url || url;
  const isPlaylist =
    ct.includes("mpegurl") ||
    ct.includes("m3u") ||
    /\.m3u8(?:\?|$)/i.test(finalUrl);

  if (isPlaylist) {
    const bodyText = await resp.text();
    const rewritten = rewriteM3u8Manifest(
      bodyText,
      finalUrl,
      `${localOrigin}/api/hls-proxy`,
      referer
    );
    reply
      .header("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
      .header("Cache-Control", "no-store")
      .send(rewritten);
    return;
  }

  reply.header("Content-Type", ct || "video/MP2T");
  const cl = resp.headers.get("content-length");
  if (cl) reply.header("Content-Length", cl);
  const nodeStream = Readable.fromWeb(resp.body as unknown as import("node:stream/web").ReadableStream);
  await reply.send(nodeStream);
}

export async function streamHlsAsMp4(
  reply: FastifyReply,
  url: string,
  filename: string,
  localOrigin: string,
  referer?: string
): Promise<void> {
  const ffmpegBin = findLocalFfmpeg();
  if (!ffmpegBin) {
    reply.code(501).send({ error: "本机未检测到 ffmpeg，无法合并 HLS 视频流为 MP4。" });
    return;
  }

  const baseName = sanitizeFilename(filename).replace(/\.(m3u8|mpd|ts|bin|file)$/i, "");
  const mp4Name = baseName.toLowerCase().endsWith(".mp4") ? baseName : `${baseName}.mp4`;

  const proxyParams = new URLSearchParams({ url });
  if (referer && /^https?:\/\//i.test(referer)) {
    proxyParams.set("referer", referer);
  }
  const proxiedInput = `${localOrigin}/api/hls-proxy?${proxyParams.toString()}`;

  const args: string[] = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-protocol_whitelist",
    "file,http,https,tcp,tls,crypto,data",
    "-allowed_extensions",
    "ALL",
    "-allowed_segment_extensions",
    "ALL",
    "-i",
    proxiedInput,
    "-c",
    "copy",
    "-movflags",
    "frag_keyframe+empty_moov+faststart",
    "-f",
    "mp4",
    "pipe:1"
  ];

  // Clear proxy env for loopback so ffmpeg connects directly to 127.0.0.1
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.http_proxy;
  delete env.https_proxy;
  delete env.HTTP_PROXY;
  delete env.HTTPS_PROXY;

  reply.hijack();
  const child = spawn(ffmpegBin, args, { env, stdio: ["ignore", "pipe", "pipe"] });

  let headersSent = false;
  let stderrText = "";

  child.stderr.on("data", (chunk: Buffer) => {
    if (stderrText.length < 4000) stderrText += chunk.toString("utf8");
  });

  child.stdout.on("data", (chunk: Buffer) => {
    if (!headersSent) {
      headersSent = true;
      reply.raw.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Disposition": encodeContentDisposition(mp4Name)
      });
    }
    if (!reply.raw.writableEnded) {
      const ok = reply.raw.write(chunk);
      if (!ok) {
        child.stdout.pause();
        reply.raw.once("drain", () => child.stdout.resume());
      }
    }
  });

  reply.raw.on("close", () => {
    if (!child.killed) {
      child.kill("SIGKILL");
    }
  });

  await new Promise<void>((resolve) => {
    child.on("error", (err) => {
      if (!headersSent && !reply.raw.writableEnded) {
        reply.raw.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        reply.raw.end(JSON.stringify({ error: `启动 ffmpeg 失败: ${err.message}` }));
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
      resolve();
    });

    child.on("close", (code) => {
      if (!headersSent && !reply.raw.writableEnded) {
        reply.raw.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
        reply.raw.end(
          JSON.stringify({
            error: `HLS 合并失败 (exit ${code})${stderrText ? ": " + stderrText.trim().slice(0, 300) : ""}`
          })
        );
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
      resolve();
    });
  });
}

const thumbCache = new Map<string, Buffer>();
const THUMB_CACHE_MAX = 120;
let activeThumbs = 0;
const thumbQueue: Array<() => void> = [];

async function acquireThumbSlot(): Promise<void> {
  if (activeThumbs < 3) {
    activeThumbs++;
    return;
  }
  await new Promise<void>((resolve) => thumbQueue.push(resolve));
  activeThumbs++;
}

function releaseThumbSlot(): void {
  activeThumbs = Math.max(0, activeThumbs - 1);
  const next = thumbQueue.shift();
  if (next) next();
}

function runFfmpegThumb(ffmpegBin: string, inputUrl: string, seekSec: string): Promise<Buffer | null> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.http_proxy;
  delete env.https_proxy;
  delete env.HTTP_PROXY;
  delete env.HTTPS_PROXY;

  const isHls = inputUrl.includes("/api/hls-proxy");
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    ...(isHls
      ? [
          "-protocol_whitelist",
          "file,http,https,tcp,tls,crypto,data",
          "-allowed_extensions",
          "ALL",
          "-allowed_segment_extensions",
          "ALL"
        ]
      : []),
    "-ss",
    seekSec,
    "-i",
    inputUrl,
    "-vframes",
    "1",
    "-vf",
    "scale=480:-1",
    "-q:v",
    "5",
    "-f",
    "image2",
    "-vcodec",
    "mjpeg",
    "pipe:1"
  ];

  return new Promise((resolve) => {
    const child = spawn(ffmpegBin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      if (!child.killed) child.kill("SIGKILL");
      resolve(null);
    }, 15000);

    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      if (code === 0 && buf.length > 500) resolve(buf);
      else resolve(null);
    });
  });
}

export async function streamHlsThumbnail(
  reply: FastifyReply,
  url: string,
  localOrigin: string,
  referer?: string
): Promise<void> {
  const cached = thumbCache.get(url);
  if (cached) {
    reply.header("Content-Type", "image/jpeg").header("Cache-Control", "public, max-age=1800").send(cached);
    return;
  }

  const ffmpegBin = findLocalFfmpeg();
  if (!ffmpegBin) {
    reply.code(404).send({ error: "ffmpeg unavailable" });
    return;
  }

  const proxyParams = new URLSearchParams();
  if (referer && /^https?:\/\//i.test(referer)) {
    proxyParams.set("referer", referer);
  }
  proxyParams.set("url", url);
  const isM3u8 = /\.m3u8(?:\?|$)/i.test(url) || url.toLowerCase().includes("m3u8");
  const endpoint = isM3u8 ? "/api/hls-proxy" : "/api/preview";
  const proxiedInput = `${localOrigin}${endpoint}?${proxyParams.toString()}`;

  await acquireThumbSlot();
  try {
    let jpg = await runFfmpegThumb(ffmpegBin, proxiedInput, "00:00:05");
    if (!jpg) {
      jpg = await runFfmpegThumb(ffmpegBin, proxiedInput, "00:00:01");
    }
    if (!jpg) {
      reply.code(404).send({ error: "无法生成视频缩略图" });
      return;
    }
    if (thumbCache.size >= THUMB_CACHE_MAX) {
      const oldest = thumbCache.keys().next().value;
      if (oldest) thumbCache.delete(oldest);
    }
    thumbCache.set(url, jpg);
    reply.header("Content-Type", "image/jpeg").header("Cache-Control", "public, max-age=1800").send(jpg);
  } finally {
    releaseThumbSlot();
  }
}

/**
 * Losslessly mux separate DASH video (.m4s) + audio (.m4s) streams (e.g. Bilibili)
 * into a single playable fragmented MP4 with sound via local ffmpeg (-c copy).
 */
export async function streamDashAsMp4(
  reply: FastifyReply,
  videoUrl: string,
  audioUrl: string,
  filename: string,
  localOrigin: string,
  referer?: string,
  inline = false
): Promise<void> {
  const ffmpegBin = findLocalFfmpeg();
  if (!ffmpegBin) {
    reply.code(501).send({ error: "本机未检测到 ffmpeg，无法合并 DASH 音视频流。" });
    return;
  }

  const baseName = sanitizeFilename(filename).replace(/\.(m4s|m3u8|mpd|ts|bin|file)$/i, "");
  const mp4Name = baseName.toLowerCase().endsWith(".mp4") ? baseName : `${baseName}.mp4`;

  const makeLocalUrl = (raw: string) => {
    const p = new URLSearchParams();
    if (referer && /^https?:\/\//i.test(referer)) p.set("referer", referer);
    p.set("url", raw);
    return `${localOrigin}/api/preview?${p.toString()}`;
  };

  const args: string[] = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    makeLocalUrl(videoUrl),
    "-i",
    makeLocalUrl(audioUrl),
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c",
    "copy",
    "-movflags",
    "frag_keyframe+empty_moov+faststart",
    "-f",
    "mp4",
    "pipe:1"
  ];

  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.http_proxy;
  delete env.https_proxy;
  delete env.HTTP_PROXY;
  delete env.HTTPS_PROXY;

  reply.hijack();
  const child = spawn(ffmpegBin, args, { env, stdio: ["ignore", "pipe", "pipe"] });

  let headersSent = false;
  let stderrText = "";

  child.stderr.on("data", (chunk: Buffer) => {
    if (stderrText.length < 4000) stderrText += chunk.toString("utf8");
  });

  child.stdout.on("data", (chunk: Buffer) => {
    if (!headersSent) {
      headersSent = true;
      const headers: Record<string, string> = { "Content-Type": "video/mp4" };
      if (!inline) headers["Content-Disposition"] = encodeContentDisposition(mp4Name);
      reply.raw.writeHead(200, headers);
    }
    if (!reply.raw.writableEnded) {
      const ok = reply.raw.write(chunk);
      if (!ok) {
        child.stdout.pause();
        reply.raw.once("drain", () => child.stdout.resume());
      }
    }
  });

  reply.raw.on("close", () => {
    if (!child.killed) child.kill("SIGKILL");
  });

  await new Promise<void>((resolve) => {
    child.on("error", (err) => {
      if (!headersSent && !reply.raw.writableEnded) {
        reply.raw.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        reply.raw.end(JSON.stringify({ error: `启动 ffmpeg 失败: ${err.message}` }));
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
      resolve();
    });

    child.on("close", (code) => {
      if (!headersSent && !reply.raw.writableEnded) {
        reply.raw.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
        reply.raw.end(
          JSON.stringify({
            error: `DASH 音画合流失败 (exit ${code})${stderrText ? ": " + stderrText.trim().slice(0, 300) : ""}`
          })
        );
      } else if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
      resolve();
    });
  });
}

export interface ZipItemRequest {
  url: string;
  filename: string;
  referer?: string;
}

export async function streamZipResources(
  reply: FastifyReply,
  items: ZipItemRequest[],
  zipName: string
): Promise<void> {
  const dispatcher = getHttpDispatcher();
  const archive = archiver("zip", { zlib: { level: 1 } });

  reply.hijack();
  reply.raw.writeHead(200, {
    "Content-Type": "application/zip",
    "Content-Disposition": encodeContentDisposition(zipName.endsWith(".zip") ? zipName : `${zipName}.zip`)
  });

  archive.pipe(reply.raw);

  const usedNames = new Map<string, number>();
  const uniqueName = (raw: string): string => {
    const safe = sanitizeFilename(raw);
    const count = usedNames.get(safe) || 0;
    usedNames.set(safe, count + 1);
    if (count === 0) return safe;
    const dot = safe.lastIndexOf(".");
    if (dot > 0) {
      return `${safe.slice(0, dot)}_${count}${safe.slice(dot)}`;
    }
    return `${safe}_${count}`;
  };

  const failures: string[] = [];
  const p2pLines: string[] = [];
  const concurrency = 4;
  let idx = 0;

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const item = items[idx++];
      try {
        if (/^(magnet:|ed2k:)/i.test(item.url)) {
          p2pLines.push(`# ${item.filename}\n${item.url}`);
          continue;
        }
        if (item.url.startsWith("data:")) {
          const decoded = decodeDataUri(item.url);
          if (decoded) {
            archive.append(decoded.buffer, { name: uniqueName(item.filename) });
          }
          continue;
        }
        const resp = await fetch(item.url, {
          dispatcher,
          redirect: "follow",
          headers: buildBrowserHeaders(item.referer),
          signal: AbortSignal.timeout(45000)
        });
        if (!resp.ok || !resp.body) {
          failures.push(`[HTTP ${resp.status}] ${item.filename} — ${item.url}`);
          continue;
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        archive.append(buf, { name: uniqueName(item.filename) });
      } catch (err) {
        failures.push(`[ERROR] ${item.filename} — ${item.url} (${String((err as Error)?.message || err)})`);
      }
    }
  });

  await Promise.all(workers);

  if (p2pLines.length > 0) {
    archive.append(`${p2pLines.join("\n\n")}\n`, { name: "_magnets_and_ed2k.txt" });
  }
  if (failures.length > 0) {
    archive.append(
      `以下资源下载失败：\n\n${failures.join("\n")}\n`,
      { name: "_download_errors.txt" }
    );
  }

  await archive.finalize();
}
