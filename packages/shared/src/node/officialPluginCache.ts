import { access, readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  LCODE_OFFICIAL_PLUGIN_CACHE_MARKETPLACE_ID,
  LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
} from "../plugin-marketplaces.js";

interface OfficialPluginCacheRoot {
  /** 缓存目录名，即官方插件 name。 */
  name: string;
  /** 数字感知降序后的可用版本目录，首项为最新版本。 */
  versionRoots: string[];
}

const BUNDLED_MARKETPLACE_FILE = "bundled-marketplace.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStrictDescendant(parentPath: string, childPath: string): boolean {
  const relativePath = relative(parentPath, childPath);
  return (
    relativePath.length > 0 &&
    !isAbsolute(relativePath) &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`)
  );
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * 读取 CLI 随包播种写入的 `bundled-marketplace.json` 权威缓存路径。
 * 修复依据：官方缓存目录已迁移至 `cache/lcode-plugins-official`，且同插件升级会保留
 * 多版本目录；优先遵循 bundled 分片指定的当前版本，避免读到已迁移删除的旧目录或旧版本。
 */
async function readBundledOfficialPluginCacheRoots(
  pluginStorageRoot: string,
): Promise<string[] | undefined> {
  const bundledPath = join(
    pluginStorageRoot,
    "marketplaces",
    LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    BUNDLED_MARKETPLACE_FILE,
  );
  let raw: string;
  try {
    raw = await readFile(bundledPath, "utf8");
  } catch {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.manifest)) {
    return undefined;
  }
  const plugins = Array.isArray(parsed.manifest.plugins)
    ? parsed.manifest.plugins.filter(isRecord)
    : [];
  const officialCacheRoot = resolve(
    pluginStorageRoot,
    "cache",
    LCODE_OFFICIAL_PLUGIN_CACHE_MARKETPLACE_ID,
  );
  const roots: string[] = [];
  for (const plugin of plugins) {
    const name = typeof plugin.name === "string" ? plugin.name.trim() : "";
    const cachePath = typeof plugin.cachePath === "string" ? plugin.cachePath.trim() : "";
    if (!name || !cachePath) continue;
    const pluginCacheRoot = resolve(officialCacheRoot, name);
    const resolvedCachePath = resolve(cachePath);
    if (
      !isStrictDescendant(officialCacheRoot, pluginCacheRoot) ||
      !isStrictDescendant(pluginCacheRoot, resolvedCachePath)
    ) {
      continue;
    }
    if (await pathExists(resolvedCachePath)) {
      roots.push(resolvedCachePath);
    }
  }
  return roots;
}

/**
 * 扫描 `<plugins storage>/cache/lcode-plugins-official/<name>/<version>/`。
 * 内置官方插件由 CLI seed 到这里、没有 installed_plugins.json 记录，services 只读安装记录时会漏掉它们。
 * 版本目录跳过 CLI 的备份 / seed 锁 / 临时目录，并按数字感知降序排序，与 CLI 回退选取一致。
 */
export async function scanOfficialPluginCacheRoots(
  pluginStorageRoot: string,
): Promise<OfficialPluginCacheRoot[]> {
  // 修复依据：CLI 缓存命名空间已迁移为 `lcode-plugins-official` 并清理旧 `zcode-plugins-official`，
  // 此前继续拼接历史 marketplace id 导致所有服务侧官方插件缓存扫描均返回空列表。
  const cacheRoot = join(pluginStorageRoot, "cache", LCODE_OFFICIAL_PLUGIN_CACHE_MARKETPLACE_ID);
  let pluginEntries;
  try {
    pluginEntries = await readdir(cacheRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const roots: OfficialPluginCacheRoot[] = [];
  for (const pluginEntry of pluginEntries) {
    if (!pluginEntry.isDirectory()) continue;
    const pluginDir = join(cacheRoot, pluginEntry.name);
    let versionEntries;
    try {
      versionEntries = await readdir(pluginDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const versionRoots = versionEntries
      .filter((entry) => entry.isDirectory() && !isTransientCacheEntryName(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) =>
        right.localeCompare(left, undefined, { numeric: true, sensitivity: "base" }),
      )
      .map((version) => join(pluginDir, version));
    if (versionRoots.length > 0) {
      roots.push({ name: pluginEntry.name, versionRoots });
    }
  }
  return roots.sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * 解析当前生效的官方插件缓存根目录列表：
 * 存在 `bundled-marketplace.json` 时严格采用其声明的当前版本目录；
 * 无分片（如隔离测试或仅含缓存目录）时回退扫描 `cache/lcode-plugins-official` 并取各插件最新版本。
 */
export async function resolveOfficialPluginCacheRoots(
  pluginStorageRoot: string,
): Promise<string[]> {
  const bundledRoots = await readBundledOfficialPluginCacheRoots(pluginStorageRoot);
  if (bundledRoots !== undefined) {
    return bundledRoots;
  }
  const scanned = await scanOfficialPluginCacheRoots(pluginStorageRoot);
  return scanned.flatMap((entry) => (entry.versionRoots[0] ? [entry.versionRoots[0]] : []));
}

function isTransientCacheEntryName(name: string): boolean {
  return (
    name.startsWith(".") ||
    name.endsWith(".tmp") ||
    name.includes(".backup") ||
    name.includes(".seed-lock") ||
    name.includes(".tmp-") ||
    name.includes(".staging")
  );
}
