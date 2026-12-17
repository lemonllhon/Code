import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

interface InstalledPluginRoot {
  defaultEnabled: boolean;
  marketplace: string;
  rootPath: string;
}

const INSTALLED_PLUGINS_FILE = "installed_plugins.json";
const PLUGIN_STORAGE_RELATIVE_SUFFIX = /\/cli\/plugins\/(.+)$/u;

interface InstalledPluginRecord {
  id: string;
  installPath: string;
  marketplace: string;
}

function isPathInsidePluginStorageRoot(pluginStorageRoot: string, targetPath: string): boolean {
  if (!isAbsolute(targetPath)) return false;
  const rel = relative(resolve(pluginStorageRoot), resolve(targetPath));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * 原因：变更 dataBaseDir 后，复制到新目录的 installed_plugins.json 中 installPath 仍保留旧根绝对路径；
 * Host 侧技能/命令/子智能体扫描若直接读取旧路径，在旧盘或旧目录移除后会导致已安装插件静默丢失。
 * 修复依据：当旧 installPath 指向外部 /cli/plugins/<rel> 且当前 pluginStorageRoot 下存在对应目录时，异步重定基到当前根。
 */
export async function rebaseInstalledPluginPath(
  pluginStorageRoot: string,
  installPath: string,
): Promise<string> {
  if (!installPath || isPathInsidePluginStorageRoot(pluginStorageRoot, installPath)) {
    return installPath;
  }
  const match = PLUGIN_STORAGE_RELATIVE_SUFFIX.exec(installPath.replaceAll("\\", "/"));
  if (!match?.[1]) return installPath;
  const segments = match[1].split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return installPath;
  }
  const candidate = resolve(pluginStorageRoot, ...segments);
  if (!isPathInsidePluginStorageRoot(pluginStorageRoot, candidate)) {
    return installPath;
  }
  try {
    const info = await stat(candidate);
    return info.isDirectory() ? candidate : installPath;
  } catch {
    return installPath;
  }
}

export async function rebaseInstalledPluginRecords<T extends { installPath: string }>(
  pluginStorageRoot: string,
  records: readonly T[],
): Promise<T[]> {
  return Promise.all(
    records.map(async (record) => {
      const installPath = await rebaseInstalledPluginPath(pluginStorageRoot, record.installPath);
      return installPath === record.installPath ? record : { ...record, installPath };
    }),
  );
}

export async function readNamedInstalledPluginRecords(
  pluginStorageRoot: string,
): Promise<Array<{ id: string; installPath: string; name: string; scope?: "user" | "workspace" }>> {
  try {
    const raw = await readFile(join(pluginStorageRoot, INSTALLED_PLUGINS_FILE), "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.plugins)) return [];
    const valid = parsed.plugins.filter(
      (
        item,
      ): item is { id: string; installPath: string; name: string; scope?: "user" | "workspace" } =>
        isRecord(item) &&
        typeof item.id === "string" &&
        typeof item.installPath === "string" &&
        typeof item.name === "string",
    );
    return await rebaseInstalledPluginRecords(pluginStorageRoot, valid);
  } catch {
    return [];
  }
}

export async function readInstalledPluginRoots(
  pluginStorageRoot: string,
): Promise<InstalledPluginRoot[]> {
  const records = await readInstalledPluginRecords(pluginStorageRoot);
  return records.map((record) => ({
    defaultEnabled: false,
    marketplace: record.marketplace,
    rootPath: record.installPath,
  }));
}

async function readInstalledPluginRecords(
  pluginStorageRoot: string,
): Promise<InstalledPluginRecord[]> {
  let raw: string;
  try {
    raw = await readFile(join(pluginStorageRoot, INSTALLED_PLUGINS_FILE), "utf-8");
  } catch {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.plugins)) {
    return [];
  }

  const records: InstalledPluginRecord[] = [];
  for (const item of parsed.plugins) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const marketplace = typeof item.marketplace === "string" ? item.marketplace.trim() : "";
    const rawInstallPath = typeof item.installPath === "string" ? item.installPath.trim() : "";
    if (!id || !marketplace || !rawInstallPath || !isAbsolute(rawInstallPath)) {
      continue;
    }
    const installPath = await rebaseInstalledPluginPath(pluginStorageRoot, rawInstallPath);
    records.push({ id, installPath, marketplace });
  }
  return records;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
