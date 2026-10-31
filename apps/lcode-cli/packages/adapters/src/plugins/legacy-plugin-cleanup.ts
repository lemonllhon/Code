import { lstat, readFile, readdir, rm } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { LCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@lcode/contracts";
import { resolveLCodePluginCacheMarketplaceId } from "@lcode/shared";
import { isRecord } from "./helpers.js";
import { INSTALLED_PLUGINS_FILE } from "./marketplace-files.js";
import { normalizeInstalledPluginsState } from "./marketplace-installed-storage.js";
import { ensureDefaultPluginMarketplaces } from "./marketplace-storage.js";
import { isLocalOfficialMarketplace } from "./official-marketplace.js";

const LEGACY_SEED_MARKER = ".zcode-plugin-seed.json";
const CURRENT_SEED_MARKER = ".lcode-plugin-seed.json";
const REPLACED_PLUGIN_NAMES = new Set(["browser-use", "node-repl-host"]);
const REPLACED_PUBLISHER = "Z.ai";

/** 只删除可证明来自 ZCode 的旧 seed；当前品牌资产与用户显式安装由各自 owner 保留。 */
export async function retireLegacyZCodePluginInventory(storageRoot: string): Promise<string[]> {
  ensureDefaultPluginMarketplaces(storageRoot);
  const removed: string[] = [];
  const cdnPath = join(
    storageRoot,
    "marketplaces",
    LCODE_OFFICIAL_PLUGIN_MARKETPLACE,
    "cdn-marketplace.json",
  );
  if (isLocalOfficialMarketplace(storageRoot) && (await exists(cdnPath))) {
    await rm(cdnPath, { force: true });
    removed.push(cdnPath);
  }
  const installed = normalizeInstalledPluginsState(
    await readOptionalJson(join(storageRoot, INSTALLED_PLUGINS_FILE)),
  ).plugins;
  for (const namespace of new Set([
    LCODE_OFFICIAL_PLUGIN_MARKETPLACE,
    resolveLCodePluginCacheMarketplaceId(LCODE_OFFICIAL_PLUGIN_MARKETPLACE),
  ])) {
    const cacheRoot = resolve(storageRoot, "cache", namespace);
    if (!(await isRealDirectory(cacheRoot))) continue;
    for (const plugin of await readdir(cacheRoot, { withFileTypes: true })) {
      if (!plugin.isDirectory()) continue;
      for (const version of await readdir(join(cacheRoot, plugin.name), { withFileTypes: true })) {
        if (!version.isDirectory()) continue;
        const root = resolve(cacheRoot, plugin.name, version.name);
        const within = relative(cacheRoot, root);
        if (!within || within === ".." || within.startsWith(`..${sep}`)) continue;
        const hasCurrentSeed = await exists(join(root, CURRENT_SEED_MARKER));
        let marker = await readSeedProvenance(join(root, LEGACY_SEED_MARKER));
        let replacedRelease = false;
        if (hasCurrentSeed && REPLACED_PLUGIN_NAMES.has(plugin.name)) {
          const current = await readSeedProvenance(join(root, CURRENT_SEED_MARKER));
          const manifest = await readSeedProvenance(join(root, ".lcode-plugin", "plugin.json"));
          // 旧浏览器曾用新品牌 marker 发布；仅匹配 seed、版本及原发布者的完整证据才清理。
          replacedRelease =
            isRecord(manifest) &&
            manifest.name === plugin.name &&
            manifest.version === version.name &&
            isRecord(manifest.author) &&
            manifest.author.name === REPLACED_PUBLISHER;
          if (replacedRelease) marker = current;
        }
        if (
          !isRecord(marker) ||
          marker.marketplace !== LCODE_OFFICIAL_PLUGIN_MARKETPLACE ||
          marker.plugin !== plugin.name ||
          marker.pluginVersion !== version.name ||
          (marker.source !== "filesystem" && marker.source !== "sea") ||
          installed.some((record) => resolve(record.installPath) === root) ||
          (hasCurrentSeed && !replacedRelease)
        )
          continue;
        // 首次品牌迁移曾复制这些缓存；删除前核对当前 seed 标记，避免清理新版随包资产。
        await rm(root, { recursive: true, force: true });
        removed.push(root);
      }
    }
  }
  return removed;
}

async function readSeedProvenance(path: string): Promise<unknown> {
  try {
    return await readOptionalJson(path);
  } catch (error) {
    // 损坏标记不能证明来源；保留目录，不能扩大删除范围或阻断会话启动。
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function isRealDirectory(path: string): Promise<boolean> {
  if (!(await exists(path))) return false;
  const info = await lstat(path);
  return info.isDirectory() && !info.isSymbolicLink();
}

async function readOptionalJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
