import React from "react";
import { Check, Copy, Download, ExternalLink, Eye, Film, Magnet } from "lucide-react";
import type { ResourceItem } from "@shared/types";
import {
  buildDownloadUrl,
  buildHlsMp4Url,
  CATEGORY_META,
  formatBytes,
  SOURCE_LABELS
} from "../utils";

interface ResourceTableProps {
  items: ResourceItem[];
  selectedIds: Set<string>;
  ffmpegAvailable?: boolean;
  onToggle: (id: string) => void;
  onPreview: (item: ResourceItem) => void;
  onCopy: (url: string, label?: string) => void;
}

export const ResourceTable: React.FC<ResourceTableProps> = ({
  items,
  selectedIds,
  ffmpegAvailable,
  onToggle,
  onPreview,
  onCopy
}) => {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="border-b border-slate-800 text-xs text-slate-400 bg-slate-900">
            <th className="py-2.5 px-3 w-10"></th>
            <th className="py-2.5 px-3">文件名 / 链接</th>
            <th className="py-2.5 px-3 w-32">分类</th>
            <th className="py-2.5 px-3 w-24">大小</th>
            <th className="py-2.5 px-3 w-36">捕获方式</th>
            <th className="py-2.5 px-3 w-44 text-right">操作</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70 text-xs">
          {items.map((item) => {
            const selected = selectedIds.has(item.id);
            const isP2p = item.protocol === "magnet" || item.protocol === "ed2k";
            const isCloud = item.protocol === "cloud";
            const canMuxHls = Boolean(item.isStream && ffmpegAvailable && item.protocol === "http");

            return (
              <tr
                key={item.id}
                className={`transition-colors ${
                  selected ? "bg-indigo-950/30" : "hover:bg-slate-800/40"
                }`}
              >
                <td className="py-2.5 px-3">
                  <button
                    type="button"
                    onClick={() => onToggle(item.id)}
                    className={`w-5 h-5 rounded flex items-center justify-center border cursor-pointer ${
                      selected
                        ? "bg-indigo-600 border-indigo-500 text-white"
                        : "border-slate-600 text-transparent hover:border-slate-400"
                    }`}
                  >
                    <Check className="w-3 h-3" />
                  </button>
                </td>
                <td className="py-2.5 px-3 max-w-md">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-slate-200 truncate" title={item.filename}>
                      {item.filename}
                    </span>
                    {item.extractCode && (
                      <button
                        type="button"
                        onClick={() => onCopy(item.extractCode!, `已复制提取码: ${item.extractCode}`)}
                        className="shrink-0 text-[10px] font-mono px-1.5 py-0.5 rounded bg-orange-500/20 text-orange-300 border border-orange-500/40 cursor-pointer"
                      >
                        码: {item.extractCode}
                      </button>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate mt-0.5" title={item.url}>
                    {item.url}
                  </div>
                </td>
                <td className="py-2.5 px-3">
                  <span
                    className={`inline-block px-2 py-0.5 rounded border text-[11px] ${CATEGORY_META[item.category].badgeClass}`}
                  >
                    {CATEGORY_META[item.category].label} · {item.ext.toUpperCase()}
                  </span>
                </td>
                <td className="py-2.5 px-3 font-mono text-slate-300">
                  {formatBytes(item.size)}
                </td>
                <td className="py-2.5 px-3">
                  <div className="flex flex-wrap gap-1">
                    {item.sources.map((s) => (
                      <span
                        key={s}
                        className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 text-[10px]"
                      >
                        {SOURCE_LABELS[s] || s}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="py-2.5 px-3">
                  <div className="flex items-center justify-end gap-1.5">
                    {(item.category === "image" || item.category === "video" || item.category === "audio") && (
                      <button
                        type="button"
                        onClick={() => onPreview(item)}
                        title="预览"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onCopy(item.url)}
                      title="复制链接"
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    {isP2p ? (
                      <button
                        type="button"
                        onClick={() => onCopy(item.url, "已复制磁力/P2P链接")}
                        className="px-2.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Magnet className="w-3.5 h-3.5" />
                        复制
                      </button>
                    ) : isCloud ? (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-medium inline-flex items-center gap-1"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        打开
                      </a>
                    ) : canMuxHls ? (
                      <a
                        href={buildHlsMp4Url(item)}
                        download={item.filename.replace(/\.(m3u8|mpd)$/i, "") + ".mp4"}
                        title="使用本机 ffmpeg 无损合并为 MP4"
                        className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-medium inline-flex items-center gap-1"
                      >
                        <Film className="w-3.5 h-3.5" />
                        合并MP4
                      </a>
                    ) : (
                      <a
                        href={buildDownloadUrl(item)}
                        download={item.filename}
                        title="下载"
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium inline-flex items-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" />
                        下载
                      </a>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
