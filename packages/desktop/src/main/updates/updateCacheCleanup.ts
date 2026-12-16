import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import semver from "semver";
import { parse as parseYaml } from "yaml";
import { reconcileWindowsDifferentialBaseline } from "./windowsDifferentialBaseline.js";

const INSTALLER_EXTENSION_PATTERN =
  /(?:\.pkg\.tar\.zst|\.nsis\.7z|\.appimage|\.exe|\.deb|\.rpm|\.zip|\.dmg|\.7z)$/iu;
const TEMP_ARTIFACT_PREFIX_PATTERN = /^(?:\d+-)?temp-/iu;
const ARTIFACT_TRAILING_QUALIFIER_PATTERN =
  /(?:_test|-(?:win|win32|linux|mac|darwin)-(?:x64|arm64|ia32|x86_64|aarch64|universal)|[-_.](?:x64|arm64|ia32|amd64|x86_64|aarch64|i386|universal))$/iu;
const TRAILING_SEMVER_PATTERN =
  /(?:^|[-_\s])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u;

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function isSafeSinglePathSegment(value: string): boolean {
  return (
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !value.includes("\0") &&
    basename(value) === value
  );
}

function isSamePendingFileName(
  entryName: string,
  targetFileName: string,
  platform: NodeJS.Platform,
): boolean {
  return platform === "win32"
    ? entryName.toLowerCase() === targetFileName.toLowerCase()
    : entryName === targetFileName;
}

function isElectronUpdaterTempArtifact(fileName: string): boolean {
  return TEMP_ARTIFACT_PREFIX_PATTERN.test(fileName) && INSTALLER_EXTENSION_PATTERN.test(fileName);
}

function getElectronUpdaterBaseCacheDir(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  homeDir: string,
): string {
  if (platform === "win32") {
    return env["LOCALAPPDATA"]?.trim() || join(homeDir, "AppData", "Local");
  }
  if (platform === "darwin") {
    return join(homeDir, "Library", "Caches");
  }
  return env["XDG_CACHE_HOME"]?.trim() || join(homeDir, ".cache");
}

async function removeRegularFile(
  parentDir: string,
  name: string,
  onError: (error: unknown) => void,
): Promise<void> {
  const target = join(parentDir, name);
  if (dirname(target) !== parentDir) return;
  try {
    const info = await lstat(target).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (info?.isFile() && !info.isSymbolicLink()) {
      // Windows 更新重启瞬间旧 NSIS 安装器进程可能尚未完全释放 pending/*.exe 句柄，有界短重试消除 EBUSY 残留。
      await rm(target, { force: true, maxRetries: 5, retryDelay: 150 });
    }
  } catch (error) {
    if (!isMissing(error)) onError(error);
  }
}

export function extractInstallerVersionFromFileName(fileName: string): string | null {
  if (!INSTALLER_EXTENSION_PATTERN.test(fileName)) return null;
  let stem = fileName.replace(INSTALLER_EXTENSION_PATTERN, "");
  // 先剥离 _TEST 与平台/架构后缀，避免把 -win-x64 之类后缀误判成 SemVer prerelease。
  while (ARTIFACT_TRAILING_QUALIFIER_PATTERN.test(stem)) {
    stem = stem.replace(ARTIFACT_TRAILING_QUALIFIER_PATTERN, "");
  }
  const candidate = TRAILING_SEMVER_PATTERN.exec(stem)?.[1];
  return candidate ? semver.valid(candidate) : null;
}

export function resolveElectronUpdaterConfigPath(options: {
  configuredPath?: string | null;
  isPackaged: boolean;
  resourcesPath?: string | null;
  appPath?: string | null;
}): string | null {
  const configured = options.configuredPath?.trim();
  if (configured) return configured;
  if (options.isPackaged) {
    const resourcesPath = options.resourcesPath?.trim();
    return resourcesPath ? join(resourcesPath, "app-update.yml") : null;
  }
  const appPath = options.appPath?.trim();
  return appPath ? join(appPath, "dev-app-update.yml") : null;
}

export async function resolveElectronUpdaterCacheDir(options: {
  appUpdateConfigPath: string | null | undefined;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}): Promise<string | null> {
  const configPath = options.appUpdateConfigPath?.trim();
  if (!configPath) return null;
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const parsed = parseYaml(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const rawDirName = (parsed as { updaterCacheDirName?: unknown }).updaterCacheDirName;
  if (typeof rawDirName !== "string") return null;
  const dirName = rawDirName.trim();
  // 只接受 app-update.yml 声明的单级 *-updater 目录名，不回退应用名，避免误触非更新缓存目录。
  if (!isSafeSinglePathSegment(dirName) || !/-updater$/iu.test(dirName)) return null;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const resolvedHomeDir = options.homeDir ?? homedir();
  const baseCacheDir = resolve(getElectronUpdaterBaseCacheDir(platform, env, resolvedHomeDir));
  const target = join(baseCacheDir, dirName);
  return dirname(target) === baseCacheDir ? target : null;
}

type PendingMetadataState =
  | { kind: "none" }
  | { kind: "preserve"; fileName: string }
  | { kind: "unreadable"; error: unknown };

async function inspectPendingUpdateMetadata(
  pendingRoot: string,
  current: string,
): Promise<PendingMetadataState> {
  const infoPath = join(pendingRoot, "update-info.json");
  if (dirname(infoPath) !== pendingRoot) return { kind: "none" };
  let infoStat;
  try {
    infoStat = await lstat(infoPath);
  } catch (error) {
    if (isMissing(error)) return { kind: "none" };
    return { kind: "unreadable", error };
  }
  if (!infoStat.isFile() || infoStat.isSymbolicLink()) return { kind: "none" };

  let raw: string;
  try {
    raw = await readFile(infoPath, "utf8");
  } catch (error) {
    if (isMissing(error)) return { kind: "none" };
    return { kind: "unreadable", error };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { kind: "none" };
  }
  const rawFileName =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { fileName?: unknown }).fileName
      : undefined;
  if (typeof rawFileName !== "string") return { kind: "none" };
  const fileName = rawFileName.trim();
  if (!isSafeSinglePathSegment(fileName) || isElectronUpdaterTempArtifact(fileName)) {
    return { kind: "none" };
  }

  const targetPath = join(pendingRoot, fileName);
  if (dirname(targetPath) !== pendingRoot) return { kind: "none" };
  const targetStat = await lstat(targetPath).catch((error: unknown) => {
    if (isMissing(error)) return undefined;
    throw error;
  });
  if (!targetStat || !targetStat.isFile() || targetStat.isSymbolicLink()) return { kind: "none" };

  const targetVersion = extractInstallerVersionFromFileName(fileName);
  if (targetVersion && !semver.gt(targetVersion, current)) return { kind: "none" };
  return { kind: "preserve", fileName };
}

/** 只回收已由当前运行版本证明安装完成的更新缓存，未来待安装版本仍由 updater 持有。 */
export async function cleanupInstalledUpdateCache(
  directory: string,
  installedVersion: string,
  keepInstalledFor?: "mac",
): Promise<void> {
  const current = semver.valid(installedVersion);
  if (!current) return;
  const root = resolve(directory);
  try {
    const rootInfo = await lstat(root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const [, platform, version] = /^(mac|win|linux)-(.+)$/u.exec(entry.name) ?? [];
      if (!entry.isDirectory() || !version || !semver.valid(version)) continue;
      // 只保留与当前运行版本匹配的一份 DMG 作为下次差量基线，旧 DMG 由启动清理回收。
      if (keepInstalledFor === platform && version === current) continue;
      if (semver.gt(version, current)) continue;
      const target = join(root, entry.name);
      if (dirname(target) !== root) continue;
      const info = await lstat(target).catch((error: unknown) => {
        if (isMissing(error)) return undefined;
        throw error;
      });
      if (info?.isDirectory() && !info.isSymbolicLink())
        await rm(target, { recursive: true, force: true });
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

/**
 * 清理 electron-updater 自有 *-updater 目录中已安装与中断下载残留，
 * 同时保留 Windows 差量更新基线（installer.exe 与 current.blockmap）以及未来待安装缓存。
 */
export async function cleanupElectronUpdaterCache(
  updaterCacheDir: string,
  installedVersion: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const current = semver.valid(installedVersion);
  if (!current) return;
  const root = resolve(updaterCacheDir);
  let rootInfo;
  try {
    rootInfo = await lstat(root);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return;

  let firstError: unknown;
  const recordError = (error: unknown) => {
    if (firstError === undefined) firstError = error;
  };

  const pendingRoot = join(root, "pending");
  let pendingInfo;
  try {
    pendingInfo = await lstat(pendingRoot);
  } catch (error) {
    if (!isMissing(error)) recordError(error);
  }

  if (pendingInfo?.isDirectory() && !pendingInfo.isSymbolicLink()) {
    try {
      const metadataState = await inspectPendingUpdateMetadata(pendingRoot, current);
      if (metadataState.kind === "unreadable") recordError(metadataState.error);
      const keepPendingMetadata = metadataState.kind !== "none";
      const preserveFileName = metadataState.kind === "preserve" ? metadataState.fileName : null;

      for (const entry of await readdir(pendingRoot, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink()) continue;
        if (entry.name === "update-info.json" || entry.name === "current.blockmap") {
          if (!keepPendingMetadata) await removeRegularFile(pendingRoot, entry.name, recordError);
          continue;
        }
        if (preserveFileName && isSamePendingFileName(entry.name, preserveFileName, platform)) {
          continue;
        }
        if (isElectronUpdaterTempArtifact(entry.name)) {
          await removeRegularFile(pendingRoot, entry.name, recordError);
          continue;
        }
        const version = extractInstallerVersionFromFileName(entry.name);
        if (version && !semver.gt(version, current)) {
          await removeRegularFile(pendingRoot, entry.name, recordError);
        }
      }
    } catch (error) {
      if (!isMissing(error)) recordError(error);
    }
  }

  // Windows 保留单份顶层 installer.exe，并核对 current.blockmap 块总字节数与 installer.exe 一致才保留；
  // macOS 已切换至 userData/updates DMG，Linux 不依赖顶层 blockmap，均回收无用顶层旧缓存。
  if (platform === "win32") {
    await reconcileWindowsDifferentialBaseline(root, recordError);
  } else {
    const staleTopLevelFiles =
      platform === "darwin" ? ["update.zip", "current.blockmap"] : ["current.blockmap"];
    for (const fileName of staleTopLevelFiles) {
      await removeRegularFile(root, fileName, recordError);
    }
  }

  if (firstError !== undefined) throw firstError;
}

function readConfiguredUpdateConfigPath(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const candidate = (value as { _appUpdateConfigPath?: unknown })._appUpdateConfigPath;
  return typeof candidate === "string" ? candidate : null;
}

export interface StartupUpdateCacheCleanupOptions {
  userDataUpdatesDir: string;
  installedVersion: string;
  configuredUpdateConfigPath?: string | null;
  autoUpdater?: unknown;
  app?: { isPackaged: boolean; getAppPath?: () => string };
  isPackaged?: boolean;
  resourcesPath?: string | null;
  appPath?: string | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  onError?: (scope: "updates" | "electron-updater", error: unknown) => void;
}

export async function cleanupStartupUpdateCaches(
  options: StartupUpdateCacheCleanupOptions,
): Promise<void> {
  const platform = options.platform ?? process.platform;
  try {
    await cleanupInstalledUpdateCache(
      options.userDataUpdatesDir,
      options.installedVersion,
      platform === "darwin" ? "mac" : undefined,
    );
  } catch (error) {
    options.onError?.("updates", error);
  }

  try {
    const updaterCacheDir = await resolveElectronUpdaterCacheDir({
      appUpdateConfigPath: resolveElectronUpdaterConfigPath({
        configuredPath:
          options.configuredUpdateConfigPath ?? readConfiguredUpdateConfigPath(options.autoUpdater),
        isPackaged: options.isPackaged ?? options.app?.isPackaged ?? false,
        resourcesPath:
          options.resourcesPath !== undefined ? options.resourcesPath : process.resourcesPath,
        appPath:
          options.appPath ??
          (typeof options.app?.getAppPath === "function" ? options.app.getAppPath() : undefined),
      }),
      platform,
      env: options.env,
      homeDir: options.homeDir,
    });
    if (updaterCacheDir) {
      await cleanupElectronUpdaterCache(updaterCacheDir, options.installedVersion, platform);
    }
  } catch (error) {
    options.onError?.("electron-updater", error);
  }
}

export async function prepareWindowsDifferentialDownloadBaseline(options: {
  autoUpdater?: unknown;
  app: { isPackaged: boolean; getAppPath?: () => string };
  resourcesPath?: string | null;
}): Promise<boolean | null> {
  const configuredPath =
    readConfiguredUpdateConfigPath(options.autoUpdater) ??
    (typeof (options.autoUpdater as { updateConfigPath?: unknown } | undefined)
      ?.updateConfigPath === "string"
      ? ((options.autoUpdater as { updateConfigPath: string }).updateConfigPath ?? null)
      : null);
  const updaterCacheDir = await resolveElectronUpdaterCacheDir({
    appUpdateConfigPath: resolveElectronUpdaterConfigPath({
      configuredPath,
      isPackaged: options.app.isPackaged,
      resourcesPath:
        options.resourcesPath !== undefined ? options.resourcesPath : process.resourcesPath,
      appPath: typeof options.app.getAppPath === "function" ? options.app.getAppPath() : undefined,
    }),
  }).catch(() => null);
  return updaterCacheDir ? reconcileWindowsDifferentialBaseline(updaterCacheDir) : null;
}
