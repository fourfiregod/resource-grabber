import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckSquare,
  Download,
  FileDown,
  Filter,
  Crosshair,
  Globe,
  LayoutGrid,
  List,
  Loader2,
  Magnet,
  Radar,
  Search,
  Square,
  StopCircle
} from "lucide-react";
import type {
  CrawlMode,
  CrawlProgressEvent,
  CrawlResult,
  ResourceCategory,
  ResourceItem
} from "@shared/types";
import {
  buildAria2Content,
  CATEGORY_META,
  isNoiseResource,
  SOURCE_LABELS,
  triggerTextDownload
} from "./utils";
import { ResourceCard } from "./components/ResourceCard";
import { ResourceTable } from "./components/ResourceTable";
import { Lightbox } from "./components/Lightbox";

interface HealthInfo {
  ok: boolean;
  proxy: string | null;
  browser: string | null;
  ffmpeg?: boolean;
}

const CATEGORIES: Array<ResourceCategory | "all"> = [
  "all",
  "video",
  "torrent",
  "image",
  "audio",
  "document",
  "archive",
  "font",
  "other"
];

export default function App() {
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState<CrawlMode>("single");
  const [maxPages, setMaxPages] = useState(50);
  const [health, setHealth] = useState<HealthInfo | null>(null);

  const [crawling, setCrawling] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [progress, setProgress] = useState<CrawlProgressEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CrawlResult | null>(null);

  const [activeCategory, setActiveCategory] = useState<ResourceCategory | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [hideNoise, setHideNoise] = useState(false);
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [previewItem, setPreviewItem] = useState<ResourceItem | null>(null);
  const [zipping, setZipping] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const esRef = useRef<EventSource | null>(null);
  const crawlIdRef = useRef<string>("");

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d: HealthInfo) => setHealth(d))
      .catch(() => {});
    return () => {
      esRef.current?.close();
    };
  }, []);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 2500);
  };

  const handleCopy = async (text: string, label?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label || "已复制资源链接");
    } catch {
      showToast("复制失败，请手动复制");
    }
  };

  const startCrawl = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = url.trim();
    if (!trimmed || crawling) return;

    esRef.current?.close();
    const crawlId = `c_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    crawlIdRef.current = crawlId;
    setCrawling(true);
    setStopping(false);
    setError(null);
    setResult(null);
    setSelectedIds(new Set());
    setActiveCategory("all");
    setSearchQuery("");
    setProgress({ stage: "init", message: "正在建立抓取连接...", percent: 5 });

    const params = new URLSearchParams({
      url: trimmed,
      mode,
      crawlId,
      maxPages: String(Math.max(10, Math.min(300, maxPages || 50)))
    });
    const es = new EventSource(`/api/crawl-stream?${params.toString()}`);
    esRef.current = es;

    es.addEventListener("progress", (ev) => {
      try {
        setProgress(JSON.parse((ev as MessageEvent).data));
      } catch {
        // ignore
      }
    });

    es.addEventListener("result", (ev) => {
      try {
        const data: CrawlResult = JSON.parse((ev as MessageEvent).data);
        setResult(data);
      } catch (err) {
        setError(`解析结果失败: ${String(err)}`);
      } finally {
        setCrawling(false);
        es.close();
      }
    });

    es.addEventListener("crawl-error", (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        setError(data.message || "抓取失败");
      } catch {
        setError("抓取失败");
      } finally {
        setCrawling(false);
        es.close();
      }
    });

    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) return;
      setError("与本地服务的连接中断，请确认服务正在运行。");
      setCrawling(false);
      setStopping(false);
      es.close();
    };
  };

  const stopCrawl = async () => {
    if (!crawling || stopping) return;
    setStopping(true);
    if (mode === "site" && crawlIdRef.current) {
      try {
        await fetch("/api/crawl-stop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ crawlId: crawlIdRef.current })
        });
        showToast("正在停止并整理已扫描到的资源...");
        return;
      } catch {
        // fallback below
      }
    }
    esRef.current?.close();
    setCrawling(false);
    setStopping(false);
    showToast("已取消本次抓取");
  };

  const noiseCount = useMemo(() => {
    if (!result) return 0;
    return result.resources.filter(isNoiseResource).length;
  }, [result]);

  const filteredItems = useMemo(() => {
    if (!result) return [];
    const q = searchQuery.trim().toLowerCase();
    return result.resources.filter((item) => {
      if (activeCategory !== "all" && item.category !== activeCategory) return false;
      if (hideNoise && isNoiseResource(item)) return false;
      if (!q) return true;
      return (
        item.filename.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        item.ext.toLowerCase().includes(q) ||
        (item.alt || "").toLowerCase().includes(q) ||
        (item.extractCode || "").toLowerCase().includes(q)
      );
    });
  }, [result, activeCategory, searchQuery, hideNoise]);

  const magnetItems = useMemo(() => {
    if (!result) return [];
    return result.resources.filter(
      (r) => r.protocol === "magnet" || r.protocol === "ed2k"
    );
  }, [result]);

  const getHostSlug = () => {
    if (!result) return "resources";
    try {
      return new URL(result.finalUrl).hostname.replace(/[^a-zA-Z0-9.-]/g, "_");
    } catch {
      return "resources";
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of filteredItems) next.add(item.id);
      return next;
    });
  };

  const invertFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of filteredItems) {
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const handleExportTxt = () => {
    if (filteredItems.length === 0) return;
    const lines = filteredItems.map((i) =>
      i.extractCode ? `${i.url}  # 提取码: ${i.extractCode}` : i.url
    );
    triggerTextDownload(`${getHostSlug()}-links.txt`, lines.join("\n") + "\n");
    showToast(`已导出 ${filteredItems.length} 条链接到 TXT`);
  };

  const handleExportAria2 = () => {
    if (filteredItems.length === 0) return;
    triggerTextDownload(`${getHostSlug()}-aria2.txt`, buildAria2Content(filteredItems));
    showToast(`已导出 Aria2 任务清单 (${filteredItems.length} 条)`);
  };

  const handleCopyAllMagnets = async () => {
    if (magnetItems.length === 0) return;
    await handleCopy(
      magnetItems.map((m) => m.url).join("\n"),
      `已复制全部 ${magnetItems.length} 条磁力/P2P 链接`
    );
  };

  const handleBatchZip = async () => {
    if (!result || selectedIds.size === 0 || zipping) return;
    const chosen = result.resources.filter((r) => selectedIds.has(r.id));
    if (chosen.length === 0) return;

    setZipping(true);
    try {
      const host = getHostSlug();
      const resp = await fetch("/api/download-zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          zipName: `${host}-${chosen.length}files.zip`,
          items: chosen.map((c) => ({
            url: c.url,
            filename: c.filename,
            referer: c.referer
          }))
        })
      });
      if (!resp.ok) throw new Error(`打包失败 (HTTP ${resp.status})`);
      const blob = await resp.blob();
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      a.download = `${host}-${chosen.length}files.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(dlUrl);
      showToast(`已打包下载 ${chosen.length} 个资源`);
    } catch (err) {
      showToast(String((err as Error)?.message || err));
    } finally {
      setZipping(false);
    }
  };

  const ffmpegReady = Boolean(result?.stats.ffmpegAvailable ?? health?.ffmpeg);

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-slate-100">
      {/* Top Navbar */}
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-lg shadow-indigo-500/20">
              <Radar className="w-4.5 h-4.5 text-white" />
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-white leading-none">
                Resource Grabber <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 ml-1">v2</span>
              </h1>
              <p className="text-[11px] text-slate-400 mt-0.5">
                多层嗅探 · 种子/磁力 · HLS 转 MP4 · 子页深爬
              </p>
            </div>
          </div>

          {health && (
            <div className="hidden md:flex items-center gap-2 text-[11px] text-slate-400">
              <span className="px-2 py-1 rounded-md bg-slate-900 border border-slate-800">
                浏览器: <strong className="text-slate-200">{health.browser || "未检测到"}</strong>
              </span>
              <span className="px-2 py-1 rounded-md bg-slate-900 border border-slate-800">
                FFmpeg:{" "}
                <strong className={health.ffmpeg ? "text-emerald-400" : "text-slate-500"}>
                  {health.ffmpeg ? "已就绪" : "未安装"}
                </strong>
              </span>
              <span className="px-2 py-1 rounded-md bg-slate-900 border border-slate-800">
                代理: <strong className="text-emerald-400">{health.proxy || "直连"}</strong>
              </span>
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 flex flex-col gap-6">
        {/* Search / URL Bar Card */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5 shadow-xl">
          <form onSubmit={startCrawl} className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <Globe className="w-4.5 h-4.5 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="输入任意网页 URL，例如 https://example.com ..."
                className="w-full h-11 pl-10 pr-4 rounded-xl bg-slate-950 border border-slate-700/80 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 outline-none text-sm text-slate-100 placeholder:text-slate-500"
              />
            </div>

            {/* Two-Mode Switch: 指定 URL (大网站) vs 全站抓取 (小网站) */}
            <div className="flex rounded-xl bg-slate-950 p-1 border border-slate-800 shrink-0">
              <button
                type="button"
                onClick={() => setMode("single")}
                disabled={crawling}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer ${
                  mode === "single"
                    ? "bg-indigo-600 text-white shadow"
                    : "text-slate-400 hover:text-slate-200"
                }`}
                title="适合大网站/B站/单个视频或帖子页：仅深度抓取当前 URL"
              >
                <Crosshair className="w-3.5 h-3.5" />
                指定 URL
              </button>
              <button
                type="button"
                onClick={() => setMode("site")}
                disabled={crawling}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all cursor-pointer ${
                  mode === "site"
                    ? "bg-emerald-600 text-white shadow"
                    : "text-slate-400 hover:text-slate-200"
                }`}
                title="适合体量小的网站：自动递归扫描整站页面并智能补抓动态/视频流"
              >
                <Globe className="w-3.5 h-3.5" />
                全站抓取
              </button>
            </div>

            {crawling ? (
              <button
                type="button"
                onClick={stopCrawl}
                disabled={stopping}
                className="h-11 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white text-sm font-medium flex items-center justify-center gap-2 transition-colors shrink-0 cursor-pointer shadow-lg shadow-rose-600/20"
              >
                {stopping ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    正在收尾...
                  </>
                ) : (
                  <>
                    <StopCircle className="w-4 h-4" />
                    {mode === "site" ? "停止并查看结果" : "取消抓取"}
                  </>
                )}
              </button>
            ) : (
              <button
                type="submit"
                disabled={!url.trim()}
                className="h-11 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium flex items-center justify-center gap-2 transition-colors shrink-0 cursor-pointer shadow-lg shadow-indigo-600/20"
              >
                <Radar className="w-4 h-4" />
                {mode === "site" ? "全站开爬" : "开始爬取"}
              </button>
            )}
          </form>

          {/* Site Crawl Limit Controls + Mode Hint */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            {mode === "site" ? (
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                  <span>最多扫描</span>
                  <input
                    type="number"
                    min={10}
                    max={300}
                    value={maxPages}
                    disabled={crawling}
                    onChange={(e) =>
                      setMaxPages(Math.max(10, Math.min(300, Number(e.target.value) || 10)))
                    }
                    className="w-14 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-center font-mono text-white outline-none focus:border-emerald-500"
                  />
                  <span>页 (10–300)</span>
                </div>
                <div className="flex items-center gap-1">
                  {[20, 50, 100, 200].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={crawling}
                      onClick={() => setMaxPages(preset)}
                      className={`px-2 py-1 rounded-md border text-[11px] font-mono transition-colors cursor-pointer ${
                        maxPages === preset
                          ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-300"
                          : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {preset}页
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-indigo-300">
                <Crosshair className="w-3.5 h-3.5" />
                大网站 / 单页精准模式
              </span>
            )}

            <p className="text-slate-400">
              {mode === "site"
                ? "全站抓取（小网站）：同域 BFS 递归扫整站，遇到动态/视频页自动补浏览器嗅探，可随时停止并查看已抓到的资源。"
                : "指定 URL（大网站）：仅深度嗅探当前页面（含 B 站 DASH 音画合流、HLS 视频、图片、种子/磁力/网盘），不乱跑子页。"}
            </p>
          </div>

          {/* Live Progress Bar */}
          {crawling && progress && (
            <div className="mt-4 p-3.5 rounded-xl bg-slate-950/90 border border-slate-800">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="text-indigo-300 font-medium">{progress.message}</span>
                <span className="text-slate-400 font-mono">
                  {progress.foundSoFar !== undefined ? `已嗅探 ${progress.foundSoFar} · ` : ""}
                  {progress.percent}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-indigo-500 to-violet-500 transition-all duration-300"
                  style={{ width: `${Math.max(progress.percent, 8)}%` }}
                />
              </div>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="mt-4 p-3.5 rounded-xl bg-rose-950/40 border border-rose-500/40 text-rose-200 text-xs flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">抓取失败</p>
                <p className="text-rose-300/90 mt-0.5">{error}</p>
              </div>
            </div>
          )}
        </section>

        {/* Results Section */}
        {result && (
          <>
            {/* Summary & Warnings */}
            <section className="flex flex-col gap-3">
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-white truncate">
                    {result.pageTitle}
                  </h2>
                  <p className="text-xs text-slate-400 truncate mt-0.5">{result.finalUrl}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2.5 py-1 rounded-lg bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-medium">
                    共 {result.stats.total} 个资源
                  </span>
                  {result.stats.pagesCrawled && result.stats.pagesCrawled > 1 && (
                    <span className="px-2.5 py-1 rounded-lg bg-violet-500/15 text-violet-300 border border-violet-500/30 font-medium">
                      扫描 {result.stats.pagesCrawled} 页
                    </span>
                  )}
                  <span className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 font-mono">
                    {(result.stats.durationMs / 1000).toFixed(2)}s
                  </span>
                  {Object.entries(result.stats.bySource).map(([src, count]) => (
                    <span
                      key={src}
                      className="px-2 py-1 rounded-lg bg-slate-800/70 text-slate-400 text-[11px]"
                    >
                      {SOURCE_LABELS[src as keyof typeof SOURCE_LABELS] || src}: {count}
                    </span>
                  ))}
                </div>
              </div>

              {result.warnings.length > 0 && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-950/30 px-4 py-2.5 text-xs text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>{result.warnings.join("；")}</span>
                </div>
              )}
            </section>

            {/* Filter & Batch Action Bar */}
            <section className="sticky top-14 z-20 bg-slate-950/95 backdrop-blur-md py-3 border-b border-slate-800/80 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                {/* Category Tabs */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {CATEGORIES.map((cat) => {
                    const count =
                      cat === "all"
                        ? result.stats.total
                        : result.stats.byCategory[cat] || 0;
                    if (cat !== "all" && count === 0) return null;
                    const active = activeCategory === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setActiveCategory(cat)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer flex items-center gap-1.5 ${
                          active
                            ? "bg-indigo-600 text-white"
                            : "bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800"
                        }`}
                      >
                        {CATEGORY_META[cat].label}
                        <span
                          className={`text-[11px] font-mono px-1.5 py-0.2 rounded ${
                            active ? "bg-indigo-500/60 text-white" : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Search + Noise Filter + View Toggle */}
                <div className="flex flex-wrap items-center gap-2">
                  {noiseCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setHideNoise((v) => !v)}
                      className={`h-8 px-2.5 rounded-lg border text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
                        hideNoise
                          ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                          : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                      }`}
                      title="隐藏小于 15KB、小于 120×120 或 .ico 的小图标/装饰图"
                    >
                      <Filter className="w-3.5 h-3.5" />
                      {hideNoise ? `已隐藏小图 (${noiseCount})` : `隐藏小图标 (${noiseCount})`}
                    </button>
                  )}

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="按文件名/后缀/提取码过滤..."
                      className="h-8 pl-8 pr-3 w-48 rounded-lg bg-slate-900 border border-slate-800 focus:border-indigo-500 outline-none text-xs text-slate-200 placeholder:text-slate-500"
                    />
                  </div>
                  <div className="flex rounded-lg bg-slate-900 border border-slate-800 p-0.5">
                    <button
                      type="button"
                      onClick={() => setViewMode("grid")}
                      className={`p-1.5 rounded-md cursor-pointer ${
                        viewMode === "grid" ? "bg-slate-700 text-white" : "text-slate-400"
                      }`}
                      title="网格视图"
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode("list")}
                      className={`p-1.5 rounded-md cursor-pointer ${
                        viewMode === "list" ? "bg-slate-700 text-white" : "text-slate-400"
                      }`}
                      title="列表视图"
                    >
                      <List className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Selection & Batch Export / ZIP Controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={selectAllFiltered}
                    className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    全选当前 ({filteredItems.length})
                  </button>
                  <button
                    type="button"
                    onClick={invertFiltered}
                    className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer"
                  >
                    反选
                  </button>
                  {selectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={clearSelection}
                      className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 flex items-center gap-1 cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5" />
                      清空已选
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {magnetItems.length > 0 && (
                    <button
                      type="button"
                      onClick={handleCopyAllMagnets}
                      className="px-3 py-1.5 rounded-lg bg-orange-600/90 hover:bg-orange-500 text-white font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Magnet className="w-3.5 h-3.5" />
                      复制全部磁力 ({magnetItems.length})
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={filteredItems.length === 0}
                    onClick={handleExportTxt}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 border border-slate-800 text-slate-300 flex items-center gap-1.5 cursor-pointer"
                    title="导出当前列表所有链接为纯文本 TXT"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    导出 TXT
                  </button>

                  <button
                    type="button"
                    disabled={filteredItems.length === 0}
                    onClick={handleExportAria2}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 border border-slate-800 text-slate-300 flex items-center gap-1.5 cursor-pointer"
                    title="导出带 Referer 与文件名的 Aria2 下载任务文件"
                  >
                    <FileDown className="w-3.5 h-3.5 text-sky-400" />
                    导出 Aria2
                  </button>

                  <button
                    type="button"
                    disabled={selectedIds.size === 0 || zipping}
                    onClick={handleBatchZip}
                    className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    {zipping ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        正在流式打包 ZIP...
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        打包下载已选 ({selectedIds.size})
                      </>
                    )}
                  </button>
                </div>
              </div>
            </section>

            {/* Resource Grid / Table */}
            {filteredItems.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-500">
                当前筛选条件下没有匹配的资源。
              </div>
            ) : viewMode === "grid" ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {filteredItems.map((item) => (
                  <ResourceCard
                    key={item.id}
                    item={item}
                    selected={selectedIds.has(item.id)}
                    ffmpegAvailable={ffmpegReady}
                    onToggle={toggleSelect}
                    onPreview={setPreviewItem}
                    onCopy={handleCopy}
                  />
                ))}
              </div>
            ) : (
              <ResourceTable
                items={filteredItems}
                selectedIds={selectedIds}
                ffmpegAvailable={ffmpegReady}
                onToggle={toggleSelect}
                onPreview={setPreviewItem}
                onCopy={handleCopy}
              />
            )}
          </>
        )}

        {/* Empty State */}
        {!result && !crawling && !error && (
          <section className="flex-1 flex flex-col items-center justify-center py-16 text-center">
            <div className="w-14 h-14 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center mb-4">
              <Radar className="w-7 h-7 text-indigo-400" />
            </div>
            <h2 className="text-base font-medium text-slate-200">
              粘贴任意网页链接，一键嗅探并下载全部资源
            </h2>
            <p className="text-xs text-slate-400 max-w-lg mt-2 leading-relaxed">
              支持提取图片、高清 Srcset、音视频与 HLS 流媒体（本机 ffmpeg 一键无损合并 MP4）、种子/磁力/ed2k/网盘链接与提取码、文档、压缩包与字体；可选自动跟进同站子页，并支持一键导出 TXT / Aria2 清单。
            </p>
          </section>
        )}
      </main>

      {/* Lightbox Modal */}
      <Lightbox
        item={previewItem}
        ffmpegAvailable={ffmpegReady}
        onClose={() => setPreviewItem(null)}
        onCopy={handleCopy}
      />

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-xs text-white shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}
