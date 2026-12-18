import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { HostProxyRoute } from "./network-proxy-route.js";

const execFileAsync = promisify(execFile);
const INTERNET_SETTINGS_KEY =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
const DEFAULT_SYSTEM_PROXY_TTL_MS = 3_000;
const REG_QUERY_TIMEOUT_MS = 1_500;

export interface WindowsInternetSettingsProxy {
  enabled: boolean;
  defaultProxy?: string;
  schemeProxies: Partial<Record<"http" | "https" | "socks", string>>;
  bypassEntries: string[];
  autoConfigUrl?: string;
}

function normalizeProxyCandidate(raw: string, defaultScheme = "http"): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed)
    ? trimmed
    : `${defaultScheme}://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (
      parsed.protocol !== "http:" &&
      parsed.protocol !== "https:" &&
      parsed.protocol !== "socks:" &&
      parsed.protocol !== "socks5:" &&
      parsed.protocol !== "socks5h:"
    ) {
      return undefined;
    }
    return parsed.href.replace(/\/+$/u, "");
  } catch {
    return undefined;
  }
}

export function parseWindowsInternetSettingsRegOutput(
  stdout: string,
): WindowsInternetSettingsProxy {
  let enabled = false;
  let proxyServerRaw = "";
  let proxyOverrideRaw = "";
  let autoConfigUrl: string | undefined;

  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([A-Za-z0-9_]+)\s+REG_[A-Z_]+\s+(.*)$/u.exec(line);
    if (!match) continue;
    const name = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (name === "proxyenable") {
      enabled = value === "0x1" || value === "1";
    } else if (name === "proxyserver") {
      proxyServerRaw = value;
    } else if (name === "proxyoverride") {
      proxyOverrideRaw = value;
    } else if (name === "autoconfigurl" && value) {
      autoConfigUrl = value;
    }
  }

  let defaultProxy: string | undefined;
  const schemeProxies: Partial<Record<"http" | "https" | "socks", string>> = {};
  if (proxyServerRaw) {
    if (proxyServerRaw.includes("=")) {
      for (const part of proxyServerRaw.split(";")) {
        const eqIndex = part.indexOf("=");
        if (eqIndex <= 0) continue;
        const scheme = part.slice(0, eqIndex).trim().toLowerCase();
        const addr = part.slice(eqIndex + 1).trim();
        if (scheme === "http" || scheme === "https") {
          const normalized = normalizeProxyCandidate(addr, "http");
          if (normalized) schemeProxies[scheme] = normalized;
        } else if (scheme === "socks" || scheme === "socks5") {
          const normalized = normalizeProxyCandidate(addr, "socks5");
          if (normalized) schemeProxies.socks = normalized;
        }
      }
    } else {
      defaultProxy = normalizeProxyCandidate(proxyServerRaw, "http");
    }
  }

  const bypassEntries = proxyOverrideRaw
    .split(";")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  return {
    enabled,
    ...(defaultProxy ? { defaultProxy } : {}),
    schemeProxies,
    bypassEntries,
    ...(autoConfigUrl ? { autoConfigUrl } : {}),
  };
}

function matchesBypassPattern(hostname: string, pattern: string): boolean {
  const host = hostname.toLowerCase();
  if (pattern === "<local>") {
    return (
      !host.includes(".") ||
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]"
    );
  }
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(2);
    return host === suffix || host.endsWith(`.${suffix}`);
  }
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -1);
    return host.startsWith(prefix);
  }
  return host === pattern || host.endsWith(`.${pattern}`);
}

export function resolveWindowsSystemProxyForUrl(
  targetUrl: string,
  settings: WindowsInternetSettingsProxy | null | undefined,
): HostProxyRoute {
  if (!settings || !settings.enabled) {
    return { kind: "direct" };
  }
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { kind: "direct" };
  }
  if (settings.bypassEntries.some((pattern) => matchesBypassPattern(parsed.hostname, pattern))) {
    return { kind: "direct", noProxyMatched: true };
  }
  const schemeKey = parsed.protocol === "https:" ? "https" : "http";
  const proxyUrl =
    settings.schemeProxies[schemeKey] ??
    settings.schemeProxies.http ??
    settings.defaultProxy ??
    settings.schemeProxies.socks;
  if (!proxyUrl) {
    return { kind: "direct" };
  }
  return { kind: "proxy", proxyUrl };
}

interface CacheEntry {
  expiresAt: number;
  settings: WindowsInternetSettingsProxy;
}

let cachedEntry: CacheEntry | null = null;
let inFlightQuery: Promise<WindowsInternetSettingsProxy | null> | null = null;

export function invalidateWindowsSystemProxyCache(): void {
  cachedEntry = null;
}

async function queryWindowsRegistry(): Promise<string> {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const regExe = join(systemRoot, "System32", "reg.exe");
  const { stdout } = await execFileAsync(regExe, ["query", INTERNET_SETTINGS_KEY], {
    timeout: REG_QUERY_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 64 * 1024,
  });
  return stdout;
}

/**
 * 动态读取 Windows 注册表系统代理（短 TTL + singleflight 去重），
 * 避免固化进程启动快照导致运行期切换系统代理后失效。
 */
export async function readWindowsSystemProxy(options?: {
  ttlMs?: number;
  now?: () => number;
  platform?: NodeJS.Platform;
  execQuery?: () => Promise<string>;
}): Promise<WindowsInternetSettingsProxy | null> {
  const platform = options?.platform ?? process.platform;
  if (platform !== "win32") return null;
  const now = options?.now ?? Date.now;
  const ttlMs = options?.ttlMs ?? DEFAULT_SYSTEM_PROXY_TTL_MS;
  const currentNow = now();
  if (cachedEntry && currentNow < cachedEntry.expiresAt) {
    return cachedEntry.settings;
  }
  if (!options?.execQuery && inFlightQuery) {
    return inFlightQuery;
  }
  const run = (async () => {
    try {
      const stdout = await (options?.execQuery ?? queryWindowsRegistry)();
      const settings = parseWindowsInternetSettingsRegOutput(stdout);
      cachedEntry = { settings, expiresAt: now() + ttlMs };
      return settings;
    } catch {
      return null;
    } finally {
      if (!options?.execQuery) {
        inFlightQuery = null;
      }
    }
  })();
  if (!options?.execQuery) {
    inFlightQuery = run;
  }
  return run;
}
