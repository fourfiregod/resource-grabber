import React, { useState } from "react";
import {
  Check,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileText,
  Film,
  Image as ImageIcon,
  Magnet,
  Music,
  Play,
  Type
} from "lucide-react";
import type { ResourceItem } from "@shared/types";
import {
  buildDashMp4Url,
  buildDownloadUrl,
  buildHlsMp4Url,
  buildHlsThumbUrl,
  buildPreviewUrl,
  CATEGORY_META,
  formatBytes,
  shortHostPath,
  SOURCE_LABELS
} from "../utils";

interface ResourceCardProps {
  item: ResourceItem;
  selected: boolean;
  ffmpegAvailable?: boolean;
  onToggle: (id: string) => void;
  onPreview: (item: ResourceItem) => void;
  onCopy: (url: string, label?: string) => void;
}

const CategoryIcon: React.FC<{ item: ResourceItem }> = ({ item }) => {
  const cls = "w-8 h-8 text-slate-500";
  if (item.category === "torrent") {
    return item.protocol === "cloud" ? (
      <Cloud className="w-8 h-8 text-orange-400/80" />
    ) : (
      <Magnet className="w-8 h-8 text-orange-400/80" />
    );
  }
  switch (item.category) {
    case "image": return <ImageIcon className={cls} />;
    case "video": return <Film className={cls} />;
    case "audio": return <Music className={cls} />;
    case "document": return <FileText className={cls} />;
    case "archive": return <FileArchive className={cls} />;
    case "font": return <Type className={cls} />;
    default: return <File className={cls} />;
  }
};

export const ResourceCard: React.FC<ResourceCardProps> = ({
  item,
  selected,
  ffmpegAvailable,
  onToggle,
  onPreview,
  onCopy
}) => {
  const [imgError, setImgError] = useState(false);
  const isP2p = item.protocol === "magnet" || item.protocol === "ed2k";
  const isCloud = item.protocol === "cloud";
  const canMuxHls = Boolean(item.isStream && ffmpegAvailable && item.protocol === "http");
  const canMuxDash = Boolean(item.audioUrl && ffmpegAvailable && item.protocol === "http");

  return (
    <div
      className={`group relative flex flex-col rounded-xl border transition-all overflow-hidden bg-slate-900/80 ${
        selected
          ? "border-indigo-500 ring-1 ring-indigo-500/40"
          : "border-slate-800 hover:border-slate-600"
      }`}
    >
      {/* Preview Area */}
      <div
        className="relative h-40 bg-slate-950/90 flex items-center justify-center overflow-hidden cursor-pointer"
        onClick={() => onPreview(item)}
      >
        {item.category === "image" && !imgError ? (
          <img
            src={buildPreviewUrl(item)}
            alt={item.alt || item.filename}
            loading="lazy"
            onError={() => setImgError(true)}
            className="w-full h-full object-contain p-2 transition-transform duration-200 group-hover:scale-105"
          />
        ) : (canMuxHls || canMuxDash) && !imgError ? (
          <>
            <img
              src={buildHlsThumbUrl(item)}
              alt={item.filename}
              loading="lazy"
              onError={() => setImgError(true)}
              className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
            />
            <div className="absolute inset-0 bg-black/30 group-hover:bg-black/45 transition-colors flex items-center justify-center">
              <div className="w-10 h-10 rounded-full bg-black/70 border border-white/25 text-white flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform">
                <Play className="w-4 h-4 fill-white ml-0.5" />
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center gap-2 text-slate-500 px-3 text-center">
            <CategoryIcon item={item} />
            <span className="text-[11px] uppercase font-mono px-2 py-0.5 rounded bg-slate-800/80 text-slate-300">
              {item.isStream ? `HLS · ${item.ext}` : item.ext}
            </span>
            {item.extractCode && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCopy(item.extractCode!, `已复制提取码: ${item.extractCode}`);
                }}
                className="text-[11px] font-mono px-2 py-0.5 rounded bg-orange-500/20 text-orange-300 border border-orange-500/40 hover:bg-orange-500/30 cursor-pointer"
                title="点击复制提取码"
              >
                提取码: {item.extractCode}
              </button>
            )}
          </div>
        )}

        {/* Select Checkbox */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggle(item.id);
          }}
          aria-label="选择资源"
          className={`absolute top-2 left-2 w-6 h-6 rounded-md flex items-center justify-center border transition-colors cursor-pointer ${
            selected
              ? "bg-indigo-600 border-indigo-500 text-white"
              : "bg-slate-900/80 border-slate-600 text-transparent hover:border-slate-400"
          }`}
        >
          <Check className="w-3.5 h-3.5" />
        </button>

        {/* Category + Ext Badge */}
        <span
          className={`absolute top-2 right-2 text-[10px] font-medium px-1.5 py-0.5 rounded border backdrop-blur-sm ${CATEGORY_META[item.category].badgeClass}`}
        >
          {item.ext.toUpperCase()}
        </span>

        {/* Size / Resolution Overlay */}
        {(item.size || (item.width && item.height)) && (
          <div className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/70 text-[10px] text-slate-200 font-mono">
            {item.width && item.height ? `${item.width}×${item.height}` : ""}
            {item.width && item.height && item.size ? " · " : ""}
            {item.size ? formatBytes(item.size) : ""}
          </div>
        )}
      </div>

      {/* Info & Actions */}
      <div className="p-3 flex flex-col gap-2 flex-1">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-200 truncate" title={item.pageTitle || item.filename}>
            {item.filename}
          </p>
          {(item.category === "video" || item.pageUrl) && item.protocol === "http" && (
            <p className="text-[10px] text-slate-500 truncate mt-0.5 font-mono" title={item.url}>
              {shortHostPath(item.url)}
            </p>
          )}
          <div className="flex items-center gap-1 mt-1 flex-wrap">
            {item.sources.slice(0, 3).map((s) => (
              <span
                key={s}
                className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400"
              >
                {SOURCE_LABELS[s] || s}
              </span>
            ))}
          </div>
        </div>

        <div className="mt-auto pt-2 border-t border-slate-800/80 flex items-center justify-between gap-1">
          {isP2p ? (
            <button
              type="button"
              onClick={() => onCopy(item.url, "已复制磁力/P2P链接")}
              className="flex-1 py-1.5 px-2.5 rounded-lg bg-orange-600/90 hover:bg-orange-500 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Magnet className="w-3.5 h-3.5" />
              复制磁力
            </button>
          ) : isCloud ? (
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="flex-1 py-1.5 px-2.5 rounded-lg bg-orange-600/90 hover:bg-orange-500 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              打开网盘
            </a>
          ) : canMuxDash ? (
            <a
              href={buildDashMp4Url(item)}
              download={item.filename}
              className="flex-1 py-1.5 px-2.5 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
              title="使用本机 ffmpeg 无损合并 DASH 画面与音频为带声音的 MP4"
            >
              <Film className="w-3.5 h-3.5" />
              音画合流 MP4
            </a>
          ) : canMuxHls ? (
            <a
              href={buildHlsMp4Url(item)}
              download={item.filename.replace(/\.(m3u8|mpd)$/i, "") + ".mp4"}
              className="flex-1 py-1.5 px-2.5 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
              title="使用本机 ffmpeg 无损合并 HLS 分片为 MP4"
            >
              <Film className="w-3.5 h-3.5" />
              合并 MP4
            </a>
          ) : (
            <a
              href={buildDownloadUrl(item)}
              download={item.filename}
              className="flex-1 py-1.5 px-2.5 rounded-lg bg-indigo-600/90 hover:bg-indigo-500 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              {item.ext === "torrent" ? "下载种子" : "下载"}
            </a>
          )}

          <button
            type="button"
            onClick={() => onCopy(item.url)}
            title="复制原链接"
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          {!isP2p && (
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              title="新标签打开原链接"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
};
