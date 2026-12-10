import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  isRetiredZCodePluginId,
  stripRetiredZCodePluginConfigRecord,
} from "@lcode/shared";
import { resolveOfficialPluginCacheRoots } from "@lcode/shared/node";
import { getConfiguredDataBaseDir } from "#src/foundation/paths.js";
import { readConfigDocument } from "#src/domains/extensions/remote-sync/configDocument.js";
import { readInstalledPluginRoots } from "./installedPluginRoots.js";

const HOME_PREFIX = "~/";
const GIT_MARKER = ".git";
export const LCODE_INLINE_PLUGIN_MARKETPLACE = "inline";
export const LCODE_PLUGIN_MANIFEST_PATH = join(".lcode-plugin", "plugin.json");
export const CLAUDE_PLUGIN_MANIFEST_PATH = join(".claude-plugin", "plugin.json");
export const CODEX_PLUGIN_MANIFEST_PATH = join(".codex-plugin", "plugin.json");

interface EffectivePluginConfigSummary {
  dirs: string[];
  enabled: boolean;
  enabledPlugins: Record<string, boolean>;
  storageDir: string;
  suppressedBuiltins: string[];
}

export interface DiscoveredEnabledPlugin {
  enabled: boolean;
  manifest: Record<string, unknown>;
  marketplace: string;
  name: string;
  pluginId: string;
  rootPath: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function readBooleanRecord(value: unknown): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  if (!isRecord(value)) return result;
  for (const [key, enabled] of Object.entries(value)) {
    if (typeof enabled === "boolean") result[key] = enabled;
  }
  return result;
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
 * 解析当前用户资料根目录（`.lcode/cli/config.json` 与默认用户级资源目录的父级）。
 * 修复依据：过去 skills/commands/hooks/mcp 服务绕过 `LCODE_DATA_BASE_DIR` 与 `setDataBaseDir()`，
 * 配置自定义资料根后服务读写 `~/.lcode/cli/config.json` 而 CLI 读写 `<dataBaseDir>/.lcode/cli/config.json`，
 * 产生配置与信任状态脑裂。优先遵循动态 env / `setDataBaseDir()`，无覆盖时回退 HOME/USERPROFILE/homedir。
 */
export function resolveCliDataBaseDir(): string {
  const envDataBaseDir = process.env.LCODE_DATA_BASE_DIR?.trim();
  if (envDataBaseDir) return envDataBaseDir;
  const configured = getConfiguredDataBaseDir();
  if (configured) return configured;
  const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}

export function getUserCliSettingsDir(): string {
  return join(resolveCliDataBaseDir(), ".lcode", "cli");
}

export function getUserCliConfigPath(): string {
  return join(getUserCliSettingsDir(), "config.json");
}

/** 规范化配置中按文件路径索引的 key（统一 `/` 并在 Windows 统一盘符小写）。 */
export function normalizeConfigFilePathKey(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  return /^[A-Z]:\//.test(normalized)
    ? `${normalized[0]!.toLowerCase()}${normalized.slice(1)}`
    : normalized;
}

export function resolvePluginConfigPath(rawPath: string): string {
  const expanded = rawPath.startsWith(HOME_PREFIX)
    ? join(resolveCliDataBaseDir(), rawPath.slice(HOME_PREFIX.length))
    : rawPath;
  return isAbsolute(expanded) ? expanded : resolve(expanded);
}

export function resolvePluginStorageRoot(storageDir: string): string {
  const storageRoot = resolvePluginConfigPath(storageDir);
  const cliRoot = basename(storageRoot) === "cli" ? storageRoot : join(storageRoot, "cli");
  return join(cliRoot, "plugins");
}

export function resolveInsidePluginRoot(rootPath: string, rawPath: string): string | null {
  if (isAbsolute(rawPath)) return null;
  const resolved = resolve(rootPath, rawPath);
  const relativePath = relative(rootPath, resolved);
  if (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !relativePath.includes(`..${sep}`))
  ) {
    return resolved;
  }
  return null;
}

export function parseManifestPathList(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return readStringArray(value);
}

async function findWorktreeRoot(workingDirectory: string): Promise<string | null> {
  let current = workingDirectory;
  while (true) {
    if (await pathExists(join(current, GIT_MARKER))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * 按 CLI `project-config.adapter` 顺序收集从 worktree 根到当前 workspace 的项目级配置文件路径
 * （低优先级到高优先级：祖先优先，越靠近 workspace 优先级越高，同层 `lcode.json` 先于 `.lcode/config.json`）。
 */
export async function collectWorkspaceCliConfigPaths(workspacePath: string): Promise<string[]> {
  const worktreeRoot = await findWorktreeRoot(workspacePath);
  const dirs: string[] = [];
  if (!worktreeRoot) {
    dirs.push(workspacePath);
  } else {
    let current = workspacePath;
    while (true) {
      dirs.push(current);
      if (current === worktreeRoot || current === dirname(current)) break;
      current = dirname(current);
    }
    dirs.reverse();
  }
  const paths: string[] = [];
  for (const dir of dirs) {
    for (const candidate of [join(dir, "lcode.json"), join(dir, ".lcode", "config.json")]) {
      if (await pathExists(candidate)) paths.push(candidate);
    }
  }
  return paths;
}

function readStorageDirFromConfig(config: Record<string, unknown>): string {
  const storage = isRecord(config.storage) ? config.storage : {};
  return typeof storage.dir === "string" && storage.dir.trim().length > 0
    ? storage.dir
    : "~/.lcode";
}

function resolveProjectPluginDir(dir: string, configPath: string): string {
  const expanded = dir.startsWith(HOME_PREFIX)
    ? join(resolveCliDataBaseDir(), dir.slice(HOME_PREFIX.length))
    : dir;
  if (isAbsolute(expanded)) return expanded;
  const configDir = dirname(configPath);
  const baseDir = basename(configDir) === ".lcode" ? dirname(configDir) : configDir;
  return resolve(baseDir, expanded);
}

/**
 * 读取合并后的生效插件配置（用户 `~/.lcode/cli/config.json` + 祖先/当前工作区 `.lcode/config.json`）。
 * 修复依据：过去技能与命令服务只读用户配置、忽略工作区级 `plugins.enabledPlugins` 与 `plugins.dirs`，
 * 导致在工作区作用域启用的插件无法展示其技能与命令。
 */
async function readEffectivePluginConfig(
  workspacePath?: string,
): Promise<EffectivePluginConfigSummary> {
  const userConfig = await readConfigDocument(getUserCliConfigPath());
  const userPlugins = isRecord(userConfig.plugins) ? userConfig.plugins : {};
  let enabled = typeof userPlugins.enabled === "boolean" ? userPlugins.enabled : true;
  const dirs: string[] = readStringArray(userPlugins.dirs).map(resolvePluginConfigPath);
  let enabledPlugins: Record<string, boolean> = stripRetiredZCodePluginConfigRecord(
    readBooleanRecord(userPlugins.enabledPlugins),
  );
  const suppressedBuiltins = new Set<string>(
    readStringArray(userPlugins.suppressedBuiltins).filter((id) => !isRetiredZCodePluginId(id)),
  );
  let storageDir = readStorageDirFromConfig(userConfig);

  if (workspacePath) {
    const projectConfigPaths = await collectWorkspaceCliConfigPaths(workspacePath);
    for (const configPath of projectConfigPaths) {
      const projectConfig = await readConfigDocument(configPath);
      const projectPlugins = isRecord(projectConfig.plugins) ? projectConfig.plugins : {};
      if (typeof projectPlugins.enabled === "boolean") {
        enabled = projectPlugins.enabled;
      }
      for (const dir of readStringArray(projectPlugins.dirs)) {
        dirs.push(resolveProjectPluginDir(dir, configPath));
      }
      const projectEnabled = stripRetiredZCodePluginConfigRecord(
        readBooleanRecord(projectPlugins.enabledPlugins),
      );
      enabledPlugins = { ...enabledPlugins, ...projectEnabled };
      for (const suppressed of readStringArray(projectPlugins.suppressedBuiltins)) {
        if (!isRetiredZCodePluginId(suppressed)) suppressedBuiltins.add(suppressed);
      }
      if (isRecord(projectConfig.storage) && typeof projectConfig.storage.dir === "string") {
        const trimmed = projectConfig.storage.dir.trim();
        if (trimmed) storageDir = trimmed;
      }
    }
  }

  return {
    dirs: Array.from(new Set(dirs)),
    enabled,
    enabledPlugins,
    storageDir,
    suppressedBuiltins: [...suppressedBuiltins],
  };
}

async function findPluginManifestPath(rootPath: string): Promise<string | null> {
  for (const relativeManifest of [
    LCODE_PLUGIN_MANIFEST_PATH,
    CLAUDE_PLUGIN_MANIFEST_PATH,
    CODEX_PLUGIN_MANIFEST_PATH,
  ]) {
    const candidate = join(rootPath, relativeManifest);
    if (await pathExists(candidate)) return candidate;
  }
  return null;
}

async function readPluginManifestRecord(
  rootPath: string,
): Promise<{ manifest: Record<string, unknown>; name: string } | null> {
  const manifestPath = await findPluginManifestPath(rootPath);
  if (!manifestPath) return null;
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return null;
    const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
    if (!/^[a-z0-9][a-z0-9._-]{0,127}$/.test(name)) return null;
    return { manifest: parsed, name };
  } catch {
    return null;
  }
}

/**
 * 发现当前生效（启用且未被抑制）的全部插件根目录。
 * 优先级对齐 CLI：inline dirs > installed marketplace records > official bundled/cache roots，
 * 且官方缓存统一经 `resolveOfficialPluginCacheRoots` 从 `bundled-marketplace.json` / `cache/lcode-plugins-official` 读取。
 */
export async function discoverEnabledPluginsForWorkspace(
  workspacePath?: string,
): Promise<DiscoveredEnabledPlugin[]> {
  const config = await readEffectivePluginConfig(workspacePath);
  if (!config.enabled) return [];

  const pluginStorageRoot = resolvePluginStorageRoot(config.storageDir);
  const [officialCacheRoots, installedRoots] = await Promise.all([
    resolveOfficialPluginCacheRoots(pluginStorageRoot),
    readInstalledPluginRoots(pluginStorageRoot),
  ]);

  const candidates: Array<{
    defaultEnabled: boolean;
    isOfficialCache: boolean;
    marketplace: string;
    rootPath: string;
  }> = [
    ...config.dirs.map((rootPath) => ({
      defaultEnabled: true,
      isOfficialCache: false,
      marketplace: LCODE_INLINE_PLUGIN_MARKETPLACE,
      rootPath,
    })),
    ...installedRoots.map((record) => ({
      defaultEnabled: record.defaultEnabled,
      isOfficialCache: false,
      marketplace: record.marketplace,
      rootPath: record.rootPath,
    })),
    ...officialCacheRoots.map((rootPath) => ({
      defaultEnabled: false,
      isOfficialCache: true,
      marketplace: LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
      rootPath,
    })),
  ];

  const plugins: DiscoveredEnabledPlugin[] = [];
  const seenPluginIds = new Set<string>();
  for (const candidate of candidates) {
    const loaded = await readPluginManifestRecord(candidate.rootPath);
    if (!loaded) continue;
    const pluginId = `${loaded.name}@${candidate.marketplace}`;
    if (isRetiredZCodePluginId(pluginId)) continue;
    if (candidate.isOfficialCache && config.suppressedBuiltins.includes(pluginId)) {
      continue;
    }
    if (seenPluginIds.has(pluginId)) continue;
    seenPluginIds.add(pluginId);
    const defaultEnabled =
      candidate.defaultEnabled || DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS.has(pluginId);
    const enabled = config.enabledPlugins[pluginId] ?? defaultEnabled;
    if (!enabled) continue;
    plugins.push({
      enabled,
      manifest: loaded.manifest,
      marketplace: candidate.marketplace,
      name: loaded.name,
      pluginId,
      rootPath: candidate.rootPath,
    });
  }
  return plugins;
}
