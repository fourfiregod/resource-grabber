import { execSync } from "node:child_process";
import fs from "node:fs";
import { ProxyAgent, Agent, type Dispatcher } from "undici";

let cachedProxy: string | null | undefined = undefined;
let cachedDispatcher: Dispatcher | null = null;

/**
 * Detect Windows system proxy from registry or environment variables.
 */
export function detectSystemProxy(): string | null {
  if (cachedProxy !== undefined) return cachedProxy;

  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy;
  if (envProxy) {
    cachedProxy = normalizeProxyUrl(envProxy);
    return cachedProxy;
  }

  if (process.platform === "win32") {
    try {
      const enableOut = execSync(
        'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyEnable',
        { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }
      );
      if (/0x1/i.test(enableOut)) {
        const serverOut = execSync(
          'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyServer',
          { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }
        );
        const match = serverOut.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
        if (match && match[1]) {
          let raw = match[1].trim();
          // Handle "http=127.0.0.1:7897;https=127.0.0.1:7897" format
          if (raw.includes("=")) {
            const parts = raw.split(";");
            const httpsPart = parts.find((p) => p.toLowerCase().startsWith("https="));
            const httpPart = parts.find((p) => p.toLowerCase().startsWith("http="));
            const picked = httpsPart || httpPart || parts[0];
            raw = picked.split("=").slice(1).join("=").trim();
          }
          cachedProxy = normalizeProxyUrl(raw);
          return cachedProxy;
        }
      }
    } catch {
      // Ignore registry lookup errors
    }
  }

  cachedProxy = null;
  return cachedProxy;
}

function normalizeProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed) || /^socks/i.test(trimmed)) {
    return trimmed;
  }
  return `http://${trimmed}`;
}

export function getHttpDispatcher(): Dispatcher {
  if (cachedDispatcher) return cachedDispatcher;
  const proxy = detectSystemProxy();
  if (proxy && /^https?:\/\//i.test(proxy)) {
    cachedDispatcher = new ProxyAgent({
      uri: proxy,
      connect: { rejectUnauthorized: false },
      headersTimeout: 25000,
      bodyTimeout: 60000
    });
  } else {
    cachedDispatcher = new Agent({
      connect: { rejectUnauthorized: false },
      headersTimeout: 25000,
      bodyTimeout: 60000
    });
  }
  return cachedDispatcher;
}

export interface BrowserCandidate {
  name: string;
  executablePath: string;
}

let cachedFfmpeg: string | null | undefined = undefined;

export function findLocalFfmpeg(): string | null {
  if (cachedFfmpeg !== undefined) return cachedFfmpeg;

  const directCandidates: string[] = [];
  if (process.env.FFMPEG_PATH) directCandidates.push(process.env.FFMPEG_PATH);
  if (process.env.USERPROFILE) {
    directCandidates.push(`${process.env.USERPROFILE}\\.local\\bin\\ffmpeg.exe`);
  }
  for (const p of directCandidates) {
    if (fs.existsSync(p)) {
      cachedFfmpeg = p;
      return cachedFfmpeg;
    }
  }

  try {
    const cmd = process.platform === "win32" ? "where ffmpeg" : "which ffmpeg";
    const out = execSync(cmd, { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] });
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s.length > 0 && fs.existsSync(s));
    if (first) {
      cachedFfmpeg = first;
      return cachedFfmpeg;
    }
  } catch {
    // ffmpeg not on PATH
  }

  cachedFfmpeg = null;
  return cachedFfmpeg;
}

export function findLocalBrowser(): BrowserCandidate | null {
  const candidates: BrowserCandidate[] = [
    {
      name: "Google Chrome",
      executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    },
    {
      name: "Google Chrome (x86)",
      executablePath: "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
    },
    {
      name: "Microsoft Edge",
      executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
    },
    {
      name: "Microsoft Edge (x64)",
      executablePath: "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
    }
  ];

  if (process.env.LOCALAPPDATA) {
    candidates.push({
      name: "Google Chrome (User)",
      executablePath: `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`
    });
  }

  for (const c of candidates) {
    if (fs.existsSync(c.executablePath)) {
      return c;
    }
  }
  return null;
}

export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36";

export function buildBrowserHeaders(referer?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": DEFAULT_USER_AGENT,
    Accept: "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Sec-Ch-Ua": '"Not(A:Brand";v="99", "Google Chrome";v="133", "Chromium";v="133"',
    "Sec-Ch-Ua-Mobile": "?0",
    "Sec-Ch-Ua-Platform": '"Windows"'
  };
  if (referer) {
    headers["Referer"] = referer;
  }
  return headers;
}
