import React, { useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import { Download, ExternalLink, Copy, Film, X } from "lucide-react";
import type { ResourceItem } from "@shared/types";
import {
  buildDashMp4Url,
  buildDownloadUrl,
  buildHlsMp4Url,
  buildHlsProxyUrl,
  buildPreviewUrl,
  formatBytes,
  SOURCE_LABELS
} from "../utils";

interface LightboxProps {
  item: ResourceItem | null;
  ffmpegAvailable?: boolean;
  onClose: () => void;
  onCopy: (url: string) => void;
}

export const Lightbox: React.FC<LightboxProps> = ({
  item,
  ffmpegAvailable,
  onClose,
  onCopy
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [hlsError, setHlsError] = useState<string | null>(null);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, onClose]);

  useEffect(() => {
    setHlsError(null);
    if (!item || item.category !== "video" || !item.isStream) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    const src = buildHlsProxyUrl(item);
    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false
      });
      hls.loadSource(src);
      hls.attachMedia(videoEl);
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (data.fatal) {
          setHlsError(`HLS 预览加载失败 (${data.details})，可直接尝试右上角「合并 MP4」。`);
        }
      });
      return () => {
        hls.destroy();
      };
    }
    if (videoEl.canPlayType("application/vnd.apple.mpegurl")) {
      videoEl.src = src;
    } else {
      setHlsError("当前浏览器不支持 HLS 播放。");
    }
  }, [item]);

  if (!item) return null;
  const canMuxHls = Boolean(item.isStream && ffmpegAvailable && item.protocol === "http");
  const canMuxDash = Boolean(item.audioUrl && ffmpegAvailable && item.protocol === "http");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="relative max-w-5xl w-full max-h-[90vh] flex flex-col bg-slate-900 border border-slate-700 rounded-2xl overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-medium text-slate-100 truncate">{item.filename}</h3>
            <p className="text-xs text-slate-400 truncate mt-0.5">{item.url}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => onCopy(item.url)}
              className="px-2.5 py-1.5 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              复制链接
            </button>
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="px-2.5 py-1.5 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              原链接
            </a>
            {canMuxDash ? (
              <a
                href={buildDashMp4Url(item)}
                download={item.filename}
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-rose-600 hover:bg-rose-500 text-white flex items-center gap-1.5"
              >
                <Film className="w-3.5 h-3.5" />
                音画合流 MP4
              </a>
            ) : canMuxHls ? (
              <a
                href={buildHlsMp4Url(item)}
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-rose-600 hover:bg-rose-500 text-white flex items-center gap-1.5"
              >
                <Film className="w-3.5 h-3.5" />
                合并 MP4
              </a>
            ) : (
              <a
                href={buildDownloadUrl(item)}
                download={item.filename}
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                下载
              </a>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto flex flex-col items-center justify-center bg-slate-950/80 p-6 min-h-[340px] gap-3">
          {item.category === "image" ? (
            <img
              src={buildPreviewUrl(item)}
              alt={item.alt || item.filename}
              className="max-w-full max-h-[68vh] object-contain rounded-lg shadow-lg"
            />
          ) : item.category === "video" && item.isStream ? (
            <>
              <video
                ref={videoRef}
                controls
                playsInline
                className="max-w-full max-h-[66vh] rounded-lg bg-black shadow-lg"
              />
              {hlsError && <p className="text-xs text-amber-300">{hlsError}</p>}
            </>
          ) : item.category === "video" && canMuxDash ? (
            <video
              src={buildDashMp4Url(item, true)}
              controls
              playsInline
              className="max-w-full max-h-[68vh] rounded-lg bg-black shadow-lg"
            />
          ) : item.category === "video" ? (
            <video
              src={buildPreviewUrl(item)}
              controls
              className="max-w-full max-h-[68vh] rounded-lg bg-black"
            />
          ) : item.category === "audio" ? (
            <audio src={buildPreviewUrl(item)} controls className="w-full max-w-md" />
          ) : (
            <p className="text-sm text-slate-400">该类型暂不支持内嵌预览，可直接点击右上角下载。</p>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-slate-800 flex flex-wrap items-center gap-3 text-xs text-slate-400">
          {item.pageTitle && (
            <span className="truncate max-w-md" title={item.pageTitle}>
              来源页: <strong className="text-slate-200">{item.pageTitle}</strong>
            </span>
          )}
          <span>格式: <strong className="text-slate-200 uppercase">{item.ext}</strong></span>
          <span>大小: <strong className="text-slate-200">{formatBytes(item.size)}</strong></span>
          {item.width && item.height ? (
            <span>尺寸: <strong className="text-slate-200">{item.width} × {item.height}</strong></span>
          ) : null}
          <span className="flex items-center gap-1">
            捕获来源:
            {item.sources.map((s) => (
              <span key={s} className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                {SOURCE_LABELS[s] || s}
              </span>
            ))}
          </span>
        </div>
      </div>
    </div>
  );
};
