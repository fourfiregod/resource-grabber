export type ResourceCategory =
  | "image"
  | "video"
  | "audio"
  | "torrent"
  | "document"
  | "archive"
  | "font"
  | "other";

export type CrawlMode = "single" | "site" | "fast" | "deep";

export type ResourceSource =
  | "dom"
  | "lazy"
  | "srcset"
  | "css"
  | "script"
  | "meta"
  | "network"
  | "iframe"
  | "shadow"
  | "text"
  | "subpage";

export type ResourceProtocol = "http" | "magnet" | "ed2k" | "cloud" | "data";

export interface CrawlOptions {
  followSubpages?: boolean;
  maxSubpages?: number;
  maxPages?: number;
}

export interface ResourceItem {
  id: string;
  url: string;
  filename: string;
  ext: string;
  category: ResourceCategory;
  protocol?: ResourceProtocol;
  contentType?: string;
  size?: number;
  width?: number;
  height?: number;
  sources: ResourceSource[];
  alt?: string;
  referer: string;
  pageUrl?: string;
  pageTitle?: string;
  extractCode?: string;
  isStream?: boolean;
  audioUrl?: string;
}

export interface CrawlStats {
  total: number;
  byCategory: Record<ResourceCategory, number>;
  bySource: Partial<Record<ResourceSource, number>>;
  durationMs: number;
  engine: CrawlMode;
  proxyUsed: string | null;
  browserUsed?: string;
  pagesCrawled?: number;
  ffmpegAvailable?: boolean;
}

export interface CrawlResult {
  targetUrl: string;
  finalUrl: string;
  pageTitle: string;
  resources: ResourceItem[];
  stats: CrawlStats;
  warnings: string[];
}

export interface CrawlProgressEvent {
  stage:
    | "init"
    | "fetch"
    | "browser"
    | "scroll"
    | "sniff"
    | "extract"
    | "subpages"
    | "site-bfs"
    | "hybrid-sniff"
    | "finalize"
    | "probe"
    | "done"
    | "error";
  message: string;
  percent: number;
  foundSoFar?: number;
  pagesCrawled?: number;
  maxPages?: number;
}
