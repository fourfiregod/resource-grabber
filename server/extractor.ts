import crypto from "node:crypto";
import * as cheerio from "cheerio";
import type {
  ResourceCategory,
  ResourceItem,
  ResourceProtocol,
  ResourceSource
} from "../shared/types.js";

const EXT_CATEGORY_MAP: Record<string, ResourceCategory> = {
  jpg: "image", jpeg: "image", png: "image", gif: "image", webp: "image", avif: "image",
  svg: "image", ico: "image", bmp: "image", tif: "image", tiff: "image", heic: "image",
  heif: "image", jfif: "image", apng: "image", psd: "image",
  mp4: "video", webm: "video", mkv: "video", mov: "video", avi: "video", flv: "video",
  wmv: "video", m4v: "video", m4s: "video", ts: "video", m3u8: "video", mpd: "video", ogv: "video", "3gp": "video",
  mp3: "audio", wav: "audio", flac: "audio", aac: "audio", ogg: "audio", m4a: "audio",
  opus: "audio", wma: "audio", aiff: "audio", mid: "audio", midi: "audio",
  torrent: "torrent",
  pdf: "document", doc: "document", docx: "document", xls: "document", xlsx: "document",
  ppt: "document", pptx: "document", epub: "document", mobi: "document", azw3: "document",
  txt: "document", md: "document", csv: "document", rtf: "document", odt: "document",
  ods: "document", odp: "document", json: "document", xml: "document", yaml: "document", yml: "document",
  zip: "archive", rar: "archive", "7z": "archive", tar: "archive", gz: "archive", tgz: "archive",
  bz2: "archive", xz: "archive", exe: "archive", msi: "archive", dmg: "archive", pkg: "archive",
  apk: "archive", ipa: "archive", deb: "archive", rpm: "archive", iso: "archive",
  woff2: "font", woff: "font", ttf: "font", otf: "font", eot: "font"
};

const STREAM_EXTS = new Set(["m3u8", "mpd"]);

const CLOUD_SHARE_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "百度网盘", regex: /^https?:\/\/pan\.baidu\.com\/s\/[a-zA-Z0-9_-]+/i },
  { name: "夸克网盘", regex: /^https?:\/\/pan\.quark\.cn\/s\/[a-zA-Z0-9_-]+/i },
  { name: "阿里云盘", regex: /^https?:\/\/(?:www\.)?(?:alipan|aliyundrive)\.com\/s\/[a-zA-Z0-9_-]+/i },
  { name: "115网盘", regex: /^https?:\/\/115\.com\/s\/[a-zA-Z0-9_-]+/i },
  { name: "PikPak", regex: /^https?:\/\/mypikpak\.com\/s\/[a-zA-Z0-9_-]+/i },
  { name: "MEGA", regex: /^https?:\/\/mega\.nz\/(?:file|folder)\/[a-zA-Z0-9_#-]+/i },
  { name: "天翼云盘", regex: /^https?:\/\/cloud\.189\.cn\/(?:t|web\/share)\/[a-zA-Z0-9_-]+/i },
  { name: "123云盘", regex: /^https?:\/\/(?:www\.)?(?:123pan|123684|123865)\.com\/s\/[a-zA-Z0-9_-]+/i },
  { name: "蓝奏云", regex: /^https?:\/\/[a-z0-9-]*lanzou[a-z]\.com\/[a-zA-Z0-9_-]+/i }
];

const LAZY_IMG_ATTRS = [
  "data-src", "data-original", "data-lazy-src", "data-actualsrc", "data-url",
  "data-echo", "data-hi-res-src", "data-large-src", "data-full-src", "data-image",
  "data-img", "data-bg", "data-background", "data-background-image", "data-poster",
  "data-thumb", "data-origin", "original-src", "lazy-src", "_src"
];

const LAZY_SRCSET_ATTRS = ["srcset", "data-srcset", "data-lazy-srcset"];

const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/gif": "gif",
  "image/webp": "webp", "image/avif": "avif", "image/svg+xml": "svg", "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico", "image/bmp": "bmp",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-matroska": "mkv",
  "application/vnd.apple.mpegurl": "m3u8", "application/x-mpegurl": "m3u8", "application/dash+xml": "mpd",
  "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav",
  "audio/webm": "webm", "audio/flac": "flac",
  "application/x-bittorrent": "torrent",
  "application/pdf": "pdf", "application/zip": "zip", "application/x-zip-compressed": "zip",
  "application/x-rar-compressed": "rar", "application/x-7z-compressed": "7z",
  "application/gzip": "gz", "application/x-tar": "tar",
  "application/vnd.android.package-archive": "apk", "application/epub+zip": "epub",
  "font/woff2": "woff2", "font/woff": "woff", "font/ttf": "ttf", "font/otf": "otf"
};

export interface RawCandidate {
  url: string;
  source: ResourceSource;
  hintCategory?: ResourceCategory;
  contentType?: string;
  size?: number;
  width?: number;
  height?: number;
  alt?: string;
  pageUrl?: string;
  pageTitle?: string;
  extractCode?: string;
  isStream?: boolean;
  audioUrl?: string;
}

export function matchCloudDrive(url: string): string | null {
  for (const p of CLOUD_SHARE_PATTERNS) {
    if (p.regex.test(url)) return p.name;
  }
  return null;
}

export function resolveUrl(raw: string, baseUrl: string): string | null {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, "");
  if (!cleaned) return null;
  if (/^magnet:\?xt=urn:btih:/i.test(cleaned)) return cleaned;
  if (/^ed2k:\/\/\|file\|/i.test(cleaned)) return cleaned;
  if (
    cleaned.startsWith("javascript:") ||
    cleaned.startsWith("mailto:") ||
    cleaned.startsWith("tel:") ||
    cleaned.startsWith("about:") ||
    cleaned.startsWith("blob:") ||
    cleaned.startsWith("#")
  ) {
    return null;
  }
  if (cleaned.startsWith("data:")) {
    if (cleaned.length < 512) return null;
    return cleaned;
  }
  try {
    const resolved = new URL(cleaned, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    resolved.hash = "";
    return resolved.toString();
  } catch {
    return null;
  }
}

export function extractExtFromUrl(url: string): string {
  if (/^magnet:/i.test(url)) return "magnet";
  if (/^ed2k:/i.test(url)) return "ed2k";
  if (url.startsWith("data:")) {
    const m = url.match(/^data:([^;,]+)/i);
    if (m) return MIME_TO_EXT[m[1].toLowerCase()] || "bin";
    return "bin";
  }
  if (matchCloudDrive(url)) return "cloud";
  try {
    const u = new URL(url);
    const pathname = decodeURIComponent(u.pathname);
    const lastSeg = pathname.split("/").pop() || "";
    const dotIdx = lastSeg.lastIndexOf(".");
    if (dotIdx > 0 && dotIdx < lastSeg.length - 1) {
      const ext = lastSeg.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, "");
      if (ext.length >= 2 && ext.length <= 8) return ext;
    }
    const fmt = u.searchParams.get("format") || u.searchParams.get("fm") || u.searchParams.get("ext");
    if (fmt && EXT_CATEGORY_MAP[fmt.toLowerCase()]) return fmt.toLowerCase();
  } catch {
    // ignore
  }
  return "";
}

export function classifyResource(
  url: string,
  contentType?: string,
  hintCategory?: ResourceCategory,
  forceStream?: boolean
): {
  category: ResourceCategory;
  ext: string;
  isStream: boolean;
  protocol: ResourceProtocol;
} {
  if (/^magnet:/i.test(url)) return { category: "torrent", ext: "magnet", isStream: false, protocol: "magnet" };
  if (/^ed2k:/i.test(url)) return { category: "torrent", ext: "ed2k", isStream: false, protocol: "ed2k" };
  if (matchCloudDrive(url)) return { category: "torrent", ext: "cloud", isStream: false, protocol: "cloud" };

  const protocol: ResourceProtocol = url.startsWith("data:") ? "data" : "http";
  const mime = (contentType || "").split(";")[0].trim().toLowerCase();
  let ext = extractExtFromUrl(url);

  if (!ext && mime && MIME_TO_EXT[mime]) ext = MIME_TO_EXT[mime];
  if (forceStream && !STREAM_EXTS.has(ext)) ext = "m3u8";

  let category: ResourceCategory | undefined;
  if (forceStream) category = "video";
  else if (ext && EXT_CATEGORY_MAP[ext]) category = EXT_CATEGORY_MAP[ext];

  if (!category && mime) {
    if (mime.includes("bittorrent")) category = "torrent";
    else if (mime.startsWith("image/")) category = "image";
    else if (mime.startsWith("video/") || mime.includes("mpegurl") || mime.includes("dash+xml")) category = "video";
    else if (mime.startsWith("audio/")) category = "audio";
    else if (mime.startsWith("font/")) category = "font";
    else if (mime.includes("pdf") || mime.includes("word") || mime.includes("excel") || mime.includes("powerpoint") || mime.includes("epub")) category = "document";
    else if (mime.includes("zip") || mime.includes("rar") || mime.includes("7z") || mime.includes("gzip") || mime.includes("tar") || mime.includes("octet-stream")) category = "archive";
  }

  if (!category) category = hintCategory || "other";

  const isStream = Boolean(forceStream) || STREAM_EXTS.has(ext) || mime.includes("mpegurl") || mime.includes("dash+xml");
  return { category, ext: ext || (category === "image" ? "img" : "file"), isStream, protocol };
}

const GENERIC_VIDEO_NAMES = new Set([
  "index.m3u8", "mixed.m3u8", "master.m3u8", "playlist.m3u8", "chunklist.m3u8",
  "stream.m3u8", "video.m3u8", "hls.m3u8", "index.mpd", "manifest.mpd",
  "index.mp4", "video.mp4", "play.mp4", "stream.mp4"
]);

function sanitizeTitleForFilename(title: string): string {
  return title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72);
}

export function deriveFilename(url: string, ext: string, index: number, alt?: string, pageTitle?: string): string {
  if (/^magnet:/i.test(url)) {
    try {
      const dnMatch = url.match(/[?&]dn=([^&]+)/i);
      if (dnMatch?.[1]) {
        const decoded = decodeURIComponent(dnMatch[1].replace(/\+/g, " ")).trim();
        if (decoded) return decoded.slice(0, 120);
      }
      if (alt && alt.length >= 2) return alt.slice(0, 100);
      const hashMatch = url.match(/btih:([a-zA-Z0-9]{32,40})/i);
      if (hashMatch?.[1]) return "magnet-" + hashMatch[1].slice(0, 12).toUpperCase();
    } catch {}
    return "magnet-" + (index + 1);
  }
  if (/^ed2k:/i.test(url)) {
    const parts = url.split("|");
    if (parts.length >= 3 && parts[2]) {
      try { return decodeURIComponent(parts[2]).slice(0, 120); } catch { return parts[2].slice(0, 120); }
    }
    return "ed2k-" + (index + 1);
  }
  const cloudName = matchCloudDrive(url);
  if (cloudName) {
    if (alt && alt.length >= 2 && !/^https?:\/\//i.test(alt)) return "[" + cloudName + "] " + alt.slice(0, 90);
    return "[" + cloudName + "] 分享链接 #" + (index + 1);
  }
  if (url.startsWith("data:")) return "inline-resource-" + (index + 1) + "." + (ext || "bin");
  try {
    const u = new URL(url);
    const segments = decodeURIComponent(u.pathname).split("/").filter(Boolean);
    const last = segments.pop() || "";
    const cleaned = last.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
    if (cleaned && cleaned.length <= 140) {
      const candidateName = cleaned.includes(".")
        ? cleaned
        : ext && ext !== "file" && ext !== "img"
          ? cleaned + "." + ext
          : cleaned;
      if (pageTitle && GENERIC_VIDEO_NAMES.has(candidateName.toLowerCase())) {
        const cleanTitle = sanitizeTitleForFilename(pageTitle);
        if (cleanTitle.length >= 2) {
          return cleanTitle + "." + (ext || "m3u8");
        }
      }
      return candidateName;
    }
  } catch {}
  const hash = crypto.createHash("md5").update(url).digest("hex").slice(0, 8);
  return "resource-" + hash + "." + (ext || "bin");
}

export function parseSrcset(srcset: string): string[] {
  const entries = srcset
    .split(",")
    .map((part) => {
      const tokens = part.trim().split(/\s+/);
      const url = tokens[0] || "";
      const desc = tokens[1] || "1x";
      let score = 1;
      if (desc.endsWith("w")) score = parseFloat(desc) || 1;
      else if (desc.endsWith("x")) score = (parseFloat(desc) || 1) * 1000;
      return { url, score };
    })
    .filter((e) => e.url.length > 0)
    .sort((a, b) => b.score - a.score);
  return entries.map((e) => e.url);
}

export function extractUrlsFromCss(cssText: string): string[] {
  const results: string[] = [];
  const regex = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(cssText)) !== null) {
    if (m[2]) results.push(m[2].trim());
  }
  return results;
}

const SCRIPT_URL_REGEX =
  /https?:\\?\/\\?\/[a-zA-Z0-9._~:/?#\[\]@!$&'()*+,;=%-]+?\.(?:jpe?g|png|gif|webp|avif|svg|ico|mp4|webm|mkv|mov|m3u8|mpd|mp3|wav|flac|m4a|ogg|aac|torrent|pdf|docx?|xlsx?|pptx?|epub|zip|rar|7z|tar|gz|exe|msi|dmg|apk|woff2?|ttf|otf)(?:\?[a-zA-Z0-9._~:/?#@!$&'()*+,;=%-]*)?/gi;

export function extractUrlsFromScriptText(text: string): string[] {
  if (!text || text.length > 3_000_000) return [];
  const normalized = text.replace(/\\u002[fF]/g, "/").replace(/\\\//g, "/");
  const matches = normalized.match(SCRIPT_URL_REGEX) || [];
  return matches.map((u) => u.replace(/[\\'",;)}\]\s]+$/, ""));
}

export function extractP2PAndCloudFromText(text: string, pageUrl: string): RawCandidate[] {
  if (!text || text.length > 2_000_000) return [];
  const results: RawCandidate[] = [];

  const magnetRegex = /magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}(?:&[a-zA-Z0-9._~:/?#@!$'()*+,;=%-]*)*/gi;
  for (const m of text.matchAll(magnetRegex)) {
    const raw = m[0].replace(/[.,;'"<>\)\]\s]+$/, "");
    results.push({ url: raw, source: "text", hintCategory: "torrent", pageUrl });
  }

  const ed2kRegex = /ed2k:\/\/\|file\|[^\s"'<>]+\|\//gi;
  for (const m of text.matchAll(ed2kRegex)) {
    results.push({ url: m[0], source: "text", hintCategory: "torrent", pageUrl });
  }

  const bareHashRegex = /(?:infohash|btih|磁力|种子|特征码|hash|校验码)[^a-fA-F0-9]{0,20}\b([a-fA-F0-9]{40})\b/gi;
  for (const m of text.matchAll(bareHashRegex)) {
    const hash = m[1].toLowerCase();
    results.push({
      url: "magnet:?xt=urn:btih:" + hash,
      source: "text",
      hintCategory: "torrent",
      alt: "BT InfoHash (" + hash.slice(0, 12) + ")",
      pageUrl
    });
  }

  const cloudRegex =
    /https?:\/\/(?:pan\.baidu\.com\/s\/[a-zA-Z0-9_-]+|pan\.quark\.cn\/s\/[a-zA-Z0-9_-]+|(?:www\.)?(?:alipan|aliyundrive)\.com\/s\/[a-zA-Z0-9_-]+|115\.com\/s\/[a-zA-Z0-9_-]+|mypikpak\.com\/s\/[a-zA-Z0-9_-]+|mega\.nz\/(?:file|folder)\/[a-zA-Z0-9_#-]+|cloud\.189\.cn\/(?:t|web\/share)\/[a-zA-Z0-9_-]+|(?:www\.)?(?:123pan|123684|123865)\.com\/s\/[a-zA-Z0-9_-]+|[a-z0-9-]*lanzou[a-z]\.com\/[a-zA-Z0-9_-]+)(?:\?[a-zA-Z0-9._~=&%-]*)?/gi;
  for (const m of text.matchAll(cloudRegex)) {
    const rawUrl = m[0].replace(/[.,;'"<>\)\]\s]+$/, "");
    const idx = m.index ?? 0;
    const nearby = text.slice(idx, idx + rawUrl.length + 60);
    const codeMatch = nearby.match(/(?:提取码|密码|访问码|pwd|code)\s*[:：=]?\s*([a-zA-Z0-9]{4,8})/i);
    results.push({
      url: rawUrl,
      source: "text",
      hintCategory: "torrent",
      extractCode: codeMatch?.[1],
      pageUrl
    });
  }

  return results;
}

const SKIP_SUBPAGE_PATH_REGEX =
  /\/(?:login|signin|signup|register|logout|account|user|profile|settings|cart|checkout|about|contact|privacy|terms|legal|help|faq|feedback|search|cdn-cgi|wp-admin|wp-login|feed|rss)(?:\/|$|\?)/i;

const BOOST_SUBPAGE_PATH_REGEX =
  /\/(?:play|watch|video|vod|detail|movie|anime|bangumi|episode|ep|torrent|magnet|download|resource|file|post|article|topic|thread|item|gallery|album|photo|p|v|d)\b/i;

export function extractSubpageLinks(html: string, baseUrl: string, limit: number): string[] {
  const $ = cheerio.load(html);
  let baseParsed: URL;
  try { baseParsed = new URL(baseUrl); } catch { return []; }

  const normalizeHost = (h: string) => h.toLowerCase().replace(/^www\./, "");
  const baseHost = normalizeHost(baseParsed.host);
  const baseNormalized = baseParsed.origin + baseParsed.pathname.replace(/\/+$/, "") + baseParsed.search;
  const scored = new Map<string, number>();

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    const resolved = resolveUrl(href, baseUrl);
    if (!resolved || !resolved.startsWith("http")) return;
    try {
      const u = new URL(resolved);
      if (normalizeHost(u.host) !== baseHost) return;
      const norm = u.origin + u.pathname.replace(/\/+$/, "") + u.search;
      if (norm === baseNormalized) return;
      if (u.pathname === "/" && !u.search) return;
      const ext = extractExtFromUrl(resolved);
      if (ext && EXT_CATEGORY_MAP[ext]) return;
      if (SKIP_SUBPAGE_PATH_REGEX.test(u.pathname)) return;

      let score = 1;
      if (BOOST_SUBPAGE_PATH_REGEX.test(u.pathname)) score += 5;
      if (/\d{2,}/.test(u.pathname)) score += 3;
      if (u.pathname.split("/").filter(Boolean).length >= 2) score += 2;
      if ($(el).find("img").length > 0) score += 2;
      const textLen = $(el).text().trim().length;
      if (textLen >= 4 && textLen <= 80) score += 1;

      const prev = scored.get(resolved) || 0;
      if (score > prev) scored.set(resolved, score);
    } catch {}
  });

  return Array.from(scored.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.max(1, Math.min(30, limit)))
    .map(([url]) => url);
}

export function extractFromHtml(html: string, baseUrl: string): {
  pageTitle: string;
  candidates: RawCandidate[];
} {
  const $ = cheerio.load(html);
  const pageTitle = ($("title").first().text() || "").trim() || baseUrl;
  const candidates: RawCandidate[] = [];

  const push = (
    raw: string | undefined,
    source: ResourceSource,
    hintCategory?: ResourceCategory,
    alt?: string,
    extractCode?: string
  ) => {
    if (!raw) return;
    const url = resolveUrl(raw, baseUrl);
    if (url) candidates.push({ url, source, hintCategory, alt, pageUrl: baseUrl, pageTitle, extractCode });
  };

  $("img").each((_, el) => {
    const $el = $(el);
    const alt = ($el.attr("alt") || $el.attr("title") || "").trim() || undefined;
    push($el.attr("src"), "dom", "image", alt);
    for (const attr of LAZY_IMG_ATTRS) {
      const val = $el.attr(attr);
      if (val) push(val, "lazy", "image", alt);
    }
    for (const attr of LAZY_SRCSET_ATTRS) {
      const val = $el.attr(attr);
      if (val) {
        const urls = parseSrcset(val);
        if (urls.length > 0) push(urls[0], "srcset", "image", alt);
      }
    }
  });

  $("picture source").each((_, el) => {
    const $el = $(el);
    for (const attr of LAZY_SRCSET_ATTRS) {
      const val = $el.attr(attr);
      if (val) {
        const urls = parseSrcset(val);
        if (urls.length > 0) push(urls[0], "srcset", "image");
      }
    }
    push($el.attr("src"), "dom", "image");
  });

  $("video").each((_, el) => {
    const $el = $(el);
    push($el.attr("src"), "dom", "video");
    push($el.attr("data-src"), "lazy", "video");
    push($el.attr("poster"), "dom", "image");
    $el.find("source").each((__, srcEl) => {
      push($(srcEl).attr("src"), "dom", "video");
      push($(srcEl).attr("data-src"), "lazy", "video");
    });
  });

  $("audio").each((_, el) => {
    const $el = $(el);
    push($el.attr("src"), "dom", "audio");
    push($el.attr("data-src"), "lazy", "audio");
    $el.find("source").each((__, srcEl) => {
      push($(srcEl).attr("src"), "dom", "audio");
      push($(srcEl).attr("data-src"), "lazy", "audio");
    });
  });

  $("svg image").each((_, el) => {
    const $el = $(el);
    push($el.attr("href") || $el.attr("xlink:href"), "dom", "image");
  });

  $("embed, object").each((_, el) => {
    const $el = $(el);
    push($el.attr("src") || $el.attr("data"), "dom");
  });

  $('meta[property="og:image"], meta[name="twitter:image"], meta[itemprop="image"]').each((_, el) => {
    push($(el).attr("content"), "meta", "image");
  });
  $('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"]').each((_, el) => {
    push($(el).attr("content"), "meta", "video");
  });
  $('meta[property="og:audio"], meta[property="og:audio:url"]').each((_, el) => {
    push($(el).attr("content"), "meta", "audio");
  });
  $('link[rel*="icon"], link[rel="apple-touch-icon"]').each((_, el) => {
    push($(el).attr("href"), "meta", "image");
  });
  $('link[rel="preload"]').each((_, el) => {
    const $el = $(el);
    const asType = ($el.attr("as") || "").toLowerCase();
    const hint: ResourceCategory | undefined =
      asType === "image" ? "image" : asType === "video" ? "video" : asType === "audio" ? "audio" : asType === "font" ? "font" : undefined;
    if (hint) push($el.attr("href"), "meta", hint);
  });

  $("a[href]").each((_, el) => {
    const $el = $(el);
    const href = $el.attr("href");
    if (!href) return;
    const hasDownloadAttr = $el.attr("download") !== undefined;
    const resolved = resolveUrl(href, baseUrl);
    if (!resolved) return;
    const text = ($el.text() || $el.attr("title") || "").trim().slice(0, 120) || undefined;

    if (/^magnet:/i.test(resolved) || /^ed2k:/i.test(resolved)) {
      candidates.push({ url: resolved, source: "dom", hintCategory: "torrent", alt: text, pageUrl: baseUrl });
      return;
    }
    if (matchCloudDrive(resolved)) {
      const parentText = $el.parent().text().slice(0, 200);
      const codeMatch = parentText.match(/(?:提取码|密码|访问码|pwd|code)\s*[:：=]?\s*([a-zA-Z0-9]{4,8})/i);
      candidates.push({ url: resolved, source: "dom", hintCategory: "torrent", alt: text, extractCode: codeMatch?.[1], pageUrl: baseUrl });
      return;
    }
    const ext = extractExtFromUrl(resolved);
    if (hasDownloadAttr || (ext && EXT_CATEGORY_MAP[ext])) {
      candidates.push({ url: resolved, source: "dom", hintCategory: ext ? EXT_CATEGORY_MAP[ext] : "other", alt: text, pageUrl: baseUrl });
    }
  });

  $("[style]").each((_, el) => {
    const style = $(el).attr("style") || "";
    for (const u of extractUrlsFromCss(style)) push(u, "css");
  });
  $("style").each((_, el) => {
    const cssText = $(el).html() || "";
    for (const u of extractUrlsFromCss(cssText)) push(u, "css");
  });

  $("[data-bg], [data-background], [data-background-image]").each((_, el) => {
    const $el = $(el);
    push($el.attr("data-bg") || $el.attr("data-background") || $el.attr("data-background-image"), "lazy", "image");
  });

  $("script").each((_, el) => {
    const content = $(el).html() || "";
    // Extract Bilibili window.__playinfo__ DASH video+audio pairs directly
    if (content.includes("__playinfo__")) {
      const m = content.match(/window\.__playinfo__\s*=\s*(\{[\s\S]*\})/);
      if (m?.[1]) {
        try {
          const parsed = JSON.parse(m[1]);
          const data = parsed?.data || parsed;
          const dashVideos: any[] = Array.isArray(data?.dash?.video) ? data.dash.video : [];
          const dashAudios: any[] = Array.isArray(data?.dash?.audio) ? data.dash.audio : [];
          const bestAudio = dashAudios
            .slice()
            .sort((a, b) => (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0))[0];
          const bestAudioUrl: string | undefined = bestAudio?.baseUrl || bestAudio?.base_url;

          // Pick top unique resolutions (prefer AVC/H.264 for universal MP4 compatibility)
          const byRes = new Map<string, any>();
          for (const v of dashVideos) {
            const vUrl = v?.baseUrl || v?.base_url;
            if (!vUrl) continue;
            const resKey = `${v.width || 0}x${v.height || 0}`;
            const prev = byRes.get(resKey);
            const isAvc = String(v.codecs || "").toLowerCase().startsWith("avc");
            const prevAvc = prev ? String(prev.codecs || "").toLowerCase().startsWith("avc") : false;
            if (!prev || (isAvc && !prevAvc) || (isAvc === prevAvc && (Number(v.bandwidth) || 0) > (Number(prev.bandwidth) || 0))) {
              byRes.set(resKey, v);
            }
          }
          for (const v of Array.from(byRes.values()).slice(0, 3)) {
            const vUrl = v.baseUrl || v.base_url;
            candidates.push({
              url: vUrl,
              audioUrl: bestAudioUrl,
              source: "script",
              hintCategory: "video",
              width: Number(v.width) || undefined,
              height: Number(v.height) || undefined,
              pageUrl: baseUrl,
              pageTitle
            });
          }
        } catch {}
      }
    }
    for (const u of extractUrlsFromScriptText(content)) push(u, "script");
  });

  const bodyText = $("body").text() || "";
  candidates.push(...extractP2PAndCloudFromText(bodyText, baseUrl));

  return { pageTitle, candidates };
}

export function mergeCandidates(candidates: RawCandidate[], referer: string): ResourceItem[] {
  const map = new Map<string, {
    url: string; sources: Set<ResourceSource>; hintCategory?: ResourceCategory;
    contentType?: string; size?: number; width?: number; height?: number;
    alt?: string; pageUrl?: string; pageTitle?: string; extractCode?: string; isStream?: boolean; audioUrl?: string;
  }>();

  for (const c of candidates) {
    if (!c.url) continue;
    const lowerUrl = c.url.toLowerCase();
    if (
      lowerUrl.includes("google-analytics.com") ||
      lowerUrl.includes("googletagmanager.com") ||
      lowerUrl.includes("doubleclick.net") ||
      lowerUrl.includes("hm.baidu.com/hm.gif")
    ) continue;

    const existing = map.get(c.url);
    if (!existing) {
      map.set(c.url, {
        url: c.url, sources: new Set([c.source]), hintCategory: c.hintCategory,
        contentType: c.contentType, size: c.size, width: c.width, height: c.height,
        alt: c.alt, pageUrl: c.pageUrl, pageTitle: c.pageTitle, extractCode: c.extractCode,
        isStream: c.isStream, audioUrl: c.audioUrl
      });
    } else {
      existing.sources.add(c.source);
      if (!existing.contentType && c.contentType) existing.contentType = c.contentType;
      if (!existing.size && c.size) existing.size = c.size;
      if (!existing.width && c.width) existing.width = c.width;
      if (!existing.height && c.height) existing.height = c.height;
      if (!existing.alt && c.alt) existing.alt = c.alt;
      if (!existing.hintCategory && c.hintCategory) existing.hintCategory = c.hintCategory;
      if (!existing.extractCode && c.extractCode) existing.extractCode = c.extractCode;
      if (!existing.pageUrl && c.pageUrl) existing.pageUrl = c.pageUrl;
      if (!existing.pageTitle && c.pageTitle) existing.pageTitle = c.pageTitle;
      if (!existing.audioUrl && c.audioUrl) existing.audioUrl = c.audioUrl;
      if (c.isStream) existing.isStream = true;
    }
  }

  const pagesWithHls = new Set<string>();
  const biliAudioByPage = new Map<string, string>();
  const pagesWithDashPair = new Set<string>();

  const isBiliAudioM4s = (u: string) => /-(?:30216|30232|30280|30250|30251)\.m4s/i.test(u);
  const isBiliVideoM4s = (u: string) => /-(?:1000\d{2}|300\d{2}|301\d{2})\.m4s/i.test(u);

  for (const entry of map.values()) {
    const pageKey = entry.pageUrl || referer;
    const c = classifyResource(entry.url, entry.contentType, entry.hintCategory, entry.isStream);
    if (c.isStream) pagesWithHls.add(pageKey);
    if (entry.audioUrl) pagesWithDashPair.add(pageKey);
    if (c.ext === "m4s" && isBiliAudioM4s(entry.url) && !biliAudioByPage.has(pageKey)) {
      biliAudioByPage.set(pageKey, entry.url);
    }
  }

  const items: ResourceItem[] = [];
  let idx = 0;
  for (const entry of map.values()) {
    const pageKey = entry.pageUrl || referer;
    const { category, ext, isStream, protocol } = classifyResource(entry.url, entry.contentType, entry.hintCategory, entry.isStream);
    if (category === "other" && ["html", "htm", "js", "mjs", "css", "php", "asp", "aspx", "jsp"].includes(ext)) continue;
    // Skip raw 3-second .ts chunks when the full .m3u8 stream on the same page was already captured
    if (ext === "ts" && pagesWithHls.has(pageKey)) continue;

    // Pair sniffed Bilibili video .m4s with its audio .m4s if __playinfo__ wasn't already paired
    let audioUrl = entry.audioUrl;
    if (ext === "m4s" && !audioUrl && isBiliVideoM4s(entry.url) && biliAudioByPage.has(pageKey)) {
      audioUrl = biliAudioByPage.get(pageKey);
      pagesWithDashPair.add(pageKey);
    }
    // Hide standalone audio-only .m4s once a paired DASH video+audio item exists on the same page
    if (ext === "m4s" && isBiliAudioM4s(entry.url) && pagesWithDashPair.has(pageKey)) continue;

    let filename = deriveFilename(entry.url, ext, idx++, entry.alt, entry.pageTitle);
    if (audioUrl && entry.pageTitle) {
      const cleanTitle = sanitizeTitleForFilename(entry.pageTitle);
      if (cleanTitle.length >= 2) {
        const resTag = entry.height ? `_${entry.height}P` : "";
        filename = `${cleanTitle}${resTag}.mp4`;
      }
    }

    const id = crypto.createHash("sha1").update(entry.url).digest("hex").slice(0, 12);
    items.push({
      id, url: entry.url, filename,
      ext: audioUrl ? "mp4" : ext,
      category, protocol, contentType: entry.contentType, size: entry.size,
      width: entry.width, height: entry.height, sources: Array.from(entry.sources),
      alt: entry.alt, referer: entry.pageUrl || referer, pageUrl: entry.pageUrl,
      pageTitle: entry.pageTitle, extractCode: entry.extractCode, isStream, audioUrl
    });
  }

  const order: Record<ResourceCategory, number> = {
    video: 0, torrent: 1, image: 2, audio: 3, document: 4, archive: 5, font: 6, other: 7
  };
  items.sort((a, b) => {
    const diff = order[a.category] - order[b.category];
    if (diff !== 0) return diff;
    return (b.size || 0) - (a.size || 0);
  });
  return items;
}
