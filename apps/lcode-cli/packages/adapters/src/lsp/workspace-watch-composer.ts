import { lstat, open, realpath } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const MAX_COMPOSER_JSON_BYTES = 256 * 1024;
const COMPOSER_VENDOR_WATCH_EXTENSIONS = new Set([".php", ".phtml", ".stub", ".json"]);
const COMPOSER_VENDOR_CACHE_DIRS = new Set([".cache", ".tmp"]);

export interface ComposerVendorScope {
  vendorPrefixes: string[];
  hasExternalPathRepo: boolean;
}

function within(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

export function normalizeWatchPrefix(relPath: string): string {
  return relPath
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/gu, "")
    .toLowerCase();
}

export function isIgnoredWatchPrefix(relPath: string, prefixes?: readonly string[]): boolean {
  if (!prefixes?.length) return false;
  const normalized = normalizeWatchPrefix(relPath);
  if (!normalized) return false;
  for (const raw of prefixes) {
    const prefix = normalizeWatchPrefix(raw);
    if (!prefix) continue;
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) return true;
  }
  return false;
}

async function readBoundedText(filePath: string, maxBytes: number): Promise<string | null> {
  try {
    const info = await lstat(filePath);
    if (!info.isFile()) return null;
    const handle = await open(filePath, "r");
    try {
      const buffer = Buffer.allocUnsafe(maxBytes + 1);
      let total = 0;
      while (total < buffer.length) {
        const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      if (total > maxBytes) return null;
      return buffer.subarray(0, total).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

function extractPathRepoUrls(rawRepos: unknown): string[] {
  const entries = Array.isArray(rawRepos)
    ? rawRepos
    : rawRepos && typeof rawRepos === "object"
      ? Object.values(rawRepos)
      : [];
  const urls: string[] = [];
  for (const item of entries) {
    if (!item || typeof item !== "object") continue;
    const repo = item as { type?: unknown; url?: unknown };
    if (repo.type === "path" && typeof repo.url === "string" && repo.url.trim()) {
      urls.push(repo.url.trim());
    }
  }
  return urls;
}

function stripGlobTail(rawUrl: string): string {
  const wildcard = rawUrl.search(/[*?[{]/u);
  if (wildcard === -1) return rawUrl;
  const before = rawUrl.slice(0, wildcard);
  const slash = Math.max(before.lastIndexOf("/"), before.lastIndexOf("\\"));
  return slash >= 0 ? before.slice(0, slash) || "." : ".";
}

/**
 * 解析单个 composer.json 声明的 vendor 目录与本地 path 仓库边界：
 * - vendor-dir 或 path 仓库越出授权工作区根、或文件超限/损坏时保守标记 hasExternalPathRepo；
 * - 不跟随越界链接。
 */
export async function inspectComposerManifest(
  composerJsonPath: string,
  canonicalWorkspace: string,
): Promise<{ vendorPrefix?: string; hasExternalPathRepo: boolean }> {
  const text = await readBoundedText(composerJsonPath, MAX_COMPOSER_JSON_BYTES);
  if (text === null) return { hasExternalPathRepo: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { hasExternalPathRepo: true };
  }
  if (!parsed || typeof parsed !== "object") return { hasExternalPathRepo: false };
  const record = parsed as { config?: Record<string, unknown>; repositories?: unknown };
  const manifestDir = dirname(composerJsonPath);
  const rawVendorDir =
    record.config && typeof record.config["vendor-dir"] === "string"
      ? record.config["vendor-dir"].trim()
      : "vendor";
  const resolvedVendor = resolve(manifestDir, rawVendorDir || "vendor");
  const canonicalVendor = await realpath(resolvedVendor).catch(() => resolvedVendor);
  if (!within(canonicalWorkspace, resolvedVendor) || !within(canonicalWorkspace, canonicalVendor)) {
    return { hasExternalPathRepo: true };
  }
  const relVendor = normalizeWatchPrefix(relative(canonicalWorkspace, resolvedVendor));
  let hasExternalPathRepo = false;
  for (const rawUrl of extractPathRepoUrls(record.repositories)) {
    const base = stripGlobTail(rawUrl);
    const resolvedRepo = resolve(manifestDir, base);
    const canonicalRepo = await realpath(resolvedRepo).catch(() => resolvedRepo);
    if (!within(canonicalWorkspace, resolvedRepo) || !within(canonicalWorkspace, canonicalRepo)) {
      hasExternalPathRepo = true;
      break;
    }
  }
  return { vendorPrefix: relVendor || undefined, hasExternalPathRepo };
}

/** 判断工作区根目录下是否存在无 composer.json 但具备 Composer 布局的根 vendor 目录。 */
export async function hasRootComposerVendorLayout(workspaceRoot: string): Promise<boolean> {
  const rootVendor = join(workspaceRoot, "vendor");
  const checks = [join(rootVendor, "autoload.php"), join(rootVendor, "composer")];
  for (const candidate of checks) {
    try {
      await lstat(candidate);
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

/**
 * 识别 Composer 依赖目录内的源码、自动加载表、包清单或整包目录替换事件。
 * 仅匹配已登记的 Composer vendor 前缀，绝不把 src/vendor/ 等普通业务目录误判为依赖目录。
 */
export function isComposerVendorPath(
  relPath: string,
  vendorPrefixes: readonly string[],
  eventType?: string,
): boolean {
  if (!vendorPrefixes.length) return false;
  const normalized = normalizeWatchPrefix(relPath);
  if (!normalized) return false;
  let matchedTail: string | undefined;
  for (const raw of vendorPrefixes) {
    const prefix = normalizeWatchPrefix(raw);
    if (!prefix) continue;
    if (normalized === prefix) {
      matchedTail = "";
      break;
    }
    if (normalized.startsWith(`${prefix}/`)) {
      matchedTail = normalized.slice(prefix.length + 1);
      break;
    }
  }
  if (matchedTail === undefined) return false;
  if (!matchedTail) return true;
  const tailParts = matchedTail.split("/").filter(Boolean);
  for (const part of tailParts) {
    if (COMPOSER_VENDOR_CACHE_DIRS.has(part)) return false;
  }
  if (eventType === "rename") return true;
  const leaf = tailParts.at(-1) ?? "";
  const ext = extname(leaf);
  if (!ext) return true;
  return COMPOSER_VENDOR_WATCH_EXTENSIONS.has(ext);
}
