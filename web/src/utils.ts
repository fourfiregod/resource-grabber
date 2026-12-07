import type { ResourceCategory, ResourceItem, ResourceSource } from "@shared/types";

export const CATEGORY_META: Record<
  ResourceCategory | "all",
  { label: string; badgeClass: string }
> = {
  all: { label: "全部", badgeClass: "bg-slate-700 text-slate-200" },
  video: { label: "视频", badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/30" },
  torrent: { label: "种子/磁力", badgeClass: "bg-orange-500/15 text-orange-300 border-orange-500/30" },
  image: { label: "图片", badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" },
  audio: { label: "音频", badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/30" },
  document: { label: "文档", badgeClass: "bg-sky-500/15 text-sky-300 border-sky-500/30" },
  archive: { label: "压缩/安装包", badgeClass: "bg-purple-500/15 text-purple-300 border-purple-500/30" },
  font: { label: "字体", badgeClass: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30" },
  other: { label: "其他", badgeClass: "bg-slate-600/25 text-slate-300 border-slate-500/30" }
};

export const SOURCE_LABELS: Record<ResourceSource, string> = {
  dom: "DOM",
  lazy: "懒加载",
  srcset: "高清Srcset",
  css: "CSS",
  script: "脚本挖掘",
  meta: "Meta",
  network: "网络嗅探",
  iframe: "Iframe",
  shadow: "ShadowDOM",
  text: "文本挖掘",
  subpage: "子页发现"
};

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val < 10 && i > 0 ? val.toFixed(1) : Math.round(val)} ${units[i]}`;
}

export function isNoiseResource(item: ResourceItem): boolean {
  if (item.category !== "image") return false;
  if (item.ext === "ico") return true;
  if (item.size !== undefined && item.size > 0 && item.size < 15 * 1024) return true;
  if (
    item.width !== undefined &&
    item.height !== undefined &&
    item.width > 0 &&
    item.height > 0 &&
    item.width < 120 &&
    item.height < 120
  ) {
    return true;
  }
  return false;
}

export function buildPreviewUrl(item: ResourceItem): string {
  if (item.url.startsWith("data:") || item.url.length > 4000) return item.url;
  const params = new URLSearchParams({
    url: item.url,
    referer: item.referer
  });
  return `/api/preview?${params.toString()}`;
}

export function buildDownloadUrl(item: ResourceItem): string {
  if (item.url.startsWith("data:")) return item.url;
  const params = new URLSearchParams({
    url: item.url,
    filename: item.filename,
    referer: item.referer
  });
  return `/api/download?${params.toString()}`;
}

export function buildHlsMp4Url(item: ResourceItem): string {
  const params = new URLSearchParams({
    url: item.url,
    filename: item.filename,
    referer: item.referer
  });
  return `/api/download-hls?${params.toString()}`;
}

export function buildDashMp4Url(item: ResourceItem, inline = false): string {
  const params = new URLSearchParams({
    videoUrl: item.url,
    audioUrl: item.audioUrl || "",
    filename: item.filename,
    referer: item.referer
  });
  if (inline) params.set("inline", "1");
  return `/api/download-dash?${params.toString()}`;
}

export function buildHlsProxyUrl(item: ResourceItem): string {
  const params = new URLSearchParams({
    url: item.url,
    referer: item.referer
  });
  return `/api/hls-proxy?${params.toString()}`;
}

export function buildHlsThumbUrl(item: ResourceItem): string {
  const params = new URLSearchParams({
    url: item.url,
    referer: item.referer
  });
  return `/api/hls-thumb?${params.toString()}`;
}

export function shortHostPath(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const tail = u.pathname.split("/").filter(Boolean).slice(-2).join("/");
    return tail ? `${u.hostname}/${tail}` : u.hostname;
  } catch {
    return rawUrl.slice(0, 48);
  }
}

export function triggerTextDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function buildAria2Content(items: ResourceItem[]): string {
  const blocks: string[] = [];
  for (const item of items) {
    if (item.url.startsWith("data:")) continue;
    const lines = [item.url];
    if (item.protocol === "http") {
      lines.push(`  out=${item.filename}`);
      if (item.referer) lines.push(`  referer=${item.referer}`);
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n") + "\n";
}
