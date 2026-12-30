import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { recoverAtomicTargetSync } from "./atomic-directory.js";
import { isRecord } from "./helpers.js";
import {
  DEFAULT_VERSION,
  INSTALLED_PLUGINS_FILE,
  getPluginCacheDir,
  parsePluginId,
  readJsonFileSync,
  writeJsonFile,
} from "./marketplace-files.js";
import type { InstalledPluginRecord, InstalledPluginsState } from "./marketplace-types.js";

const PLUGIN_STORAGE_RELATIVE_SUFFIX = /\/cli\/plugins\/(.+)$/u;

export function isPathInsidePluginStorageRoot(storageRoot: string, targetPath: string): boolean {
  if (!isAbsolute(targetPath)) return false;
  const rel = relative(resolve(storageRoot), resolve(targetPath));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * 原因：installed_plugins.json 持久化了安装时的绝对 installPath；用户变更 dataBaseDir 后，
 * 文件被原样复制到新目录，installPath 仍指向旧根路径（跨盘符或旧目录删除后插件失效）。
 * 修复依据：当 installPath 位于当前 storageRoot 之外、但具有合法 /cli/plugins/<rel> 后缀且新根下已存在对应目录时，
 * 自动重定基到当前 storageRoot 下的副本。
 */
export function rebaseInstalledPluginPathSync(storageRoot: string, installPath: string): string {
  if (!installPath || isPathInsidePluginStorageRoot(storageRoot, installPath)) {
    return installPath;
  }
  const portable = installPath.replaceAll("\\", "/");
  const match = PLUGIN_STORAGE_RELATIVE_SUFFIX.exec(portable);
  if (!match?.[1]) return installPath;
  const segments = match[1].split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return installPath;
  }
  const candidate = resolve(storageRoot, ...segments);
  if (!isPathInsidePluginStorageRoot(storageRoot, candidate)) {
    return installPath;
  }
  const recovered = recoverAtomicTargetSync(candidate);
  return existsSync(recovered) ? recovered : installPath;
}

export function loadInstalledPluginsSync(storageRoot: string): InstalledPluginsState {
  const parsed = readJsonFileSync(join(storageRoot, INSTALLED_PLUGINS_FILE));
  const normalized = normalizeInstalledPluginsState(parsed);
  return {
    ...normalized,
    plugins: normalized.plugins.map((record) => {
      const rebased = rebaseInstalledPluginPathSync(storageRoot, record.installPath);
      return rebased === record.installPath ? record : { ...record, installPath: rebased };
    }),
  };
}

export async function saveInstalledPlugins(
  storageRoot: string,
  state: InstalledPluginsState,
): Promise<void> {
  await writeJsonFile(join(storageRoot, INSTALLED_PLUGINS_FILE), state);
}

/** 安装记录由原子替换提交。只探测文件身份与版本，避免常驻会话每轮重扫插件。 */
export async function getInstalledPluginInventoryRevision(storageRoot: string): Promise<string> {
  try {
    const file = await stat(join(storageRoot, INSTALLED_PLUGINS_FILE), { bigint: true });
    return [file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join(":");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

export function listInstalledPluginRecords(storageRoot: string): InstalledPluginRecord[] {
  return loadInstalledPluginsSync(storageRoot).plugins;
}

export function resolveInstalledPluginRoot(
  storageRoot: string,
  record: InstalledPluginRecord,
): string {
  const rebased = record.installPath
    ? rebaseInstalledPluginPathSync(storageRoot, record.installPath)
    : "";
  const root =
    rebased || getPluginCacheDir(storageRoot, record.marketplace, record.name, record.version);
  return recoverAtomicTargetSync(root);
}

export function normalizeInstalledPluginsState(value: unknown): InstalledPluginsState {
  if (!isRecord(value)) return { version: 1, plugins: [] };
  const rawPlugins = value.plugins;
  if (isRecord(rawPlugins)) {
    return {
      version: 1,
      plugins: Object.entries(rawPlugins).flatMap(([pluginId, entry]) =>
        normalizeInstalledPluginRecordFromMap(pluginId, entry),
      ),
    };
  }
  const plugins = Array.isArray(rawPlugins) ? rawPlugins : [];
  return {
    version: 1,
    plugins: plugins.filter(isInstalledPluginRecord),
  };
}

export function normalizeInstalledPluginRecordFromMap(
  pluginId: string,
  entry: unknown,
): InstalledPluginRecord[] {
  const entries = Array.isArray(entry) ? entry : [entry];
  return entries.flatMap((item): InstalledPluginRecord[] => {
    if (!isRecord(item)) return [];
    const installPath = typeof item.installPath === "string" ? item.installPath : "";
    if (!installPath) return [];
    let parsed: { marketplace: string; name: string };
    try {
      parsed = parsePluginId(pluginId);
    } catch {
      return [];
    }
    const scope = item.scope === "project" || item.scope === "local" ? "workspace" : "user";
    return [
      {
        id: pluginId,
        name: parsed.name,
        marketplace: parsed.marketplace,
        version: typeof item.version === "string" ? item.version : DEFAULT_VERSION,
        installPath,
        installedAt:
          typeof item.installedAt === "string" ? item.installedAt : new Date(0).toISOString(),
        ...(typeof item.lastUpdated === "string" ? { updatedAt: item.lastUpdated } : {}),
        scope,
      },
    ];
  });
}

export function isInstalledPluginRecord(value: unknown): value is InstalledPluginRecord {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.marketplace === "string" &&
    typeof value.version === "string" &&
    typeof value.installPath === "string" &&
    typeof value.installedAt === "string" &&
    (value.scope === "user" || value.scope === "workspace")
  );
}
