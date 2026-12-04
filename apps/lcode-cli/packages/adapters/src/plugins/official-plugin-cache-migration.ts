import { lstat, readFile, readdir, rm, rmdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { LCODE_OFFICIAL_PLUGIN_MARKETPLACE } from "@lcode/contracts";
import { RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID } from "@lcode/shared";
import { isRecord } from "./helpers.js";
import { INSTALLED_PLUGINS_FILE } from "./marketplace-files.js";
import {
  normalizeInstalledPluginsState,
  saveInstalledPlugins,
} from "./marketplace-installed-storage.js";

interface OfficialPluginCacheTarget {
  name: string;
  version: string;
  rootPath: string;
  requiredPaths: readonly string[];
}

/**
 * 调用方持有 plugin storage lock；在新 `lcode-plugins-official` 资产完整后收尾旧
 * `cache/zcode-plugins-official` seed 目录与旧安装记录，不触碰无关目录。
 */
export async function completeOfficialPluginCacheMigration(
  storageRoot: string,
  targets: readonly OfficialPluginCacheTarget[],
): Promise<string[]> {
  const oldCache = resolve(storageRoot, "cache", RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID);
  const newCache = resolve(storageRoot, "cache", LCODE_OFFICIAL_PLUGIN_MARKETPLACE);
  if (!(await realDirectory(oldCache)) || !(await realDirectory(newCache))) return [];
  const state = normalizeInstalledPluginsState(
    await readJson(join(storageRoot, INSTALLED_PLUGINS_FILE)),
  );
  const removed: string[] = [];
  for (const target of targets) {
    if (!safeSegment(target.name) || !safeSegment(target.version)) continue;
    const newRoot = resolve(newCache, target.name, target.version);
    if (
      resolve(target.rootPath) !== newRoot ||
      !(await realDirectory(join(newCache, target.name))) ||
      !(await realDirectory(newRoot))
    ) {
      continue;
    }
    const marker = await readJson(join(newRoot, ".lcode-plugin-seed.json"));
    const manifest = await readJson(join(newRoot, ".lcode-plugin", "plugin.json"));
    if (
      !validCurrentMarker(marker, target.name, target.version) ||
      typeof marker.hash !== "string" ||
      !marker.hash ||
      !isRecord(manifest) ||
      manifest.name !== target.name ||
      manifest.version !== target.version
    ) {
      continue;
    }
    let complete = true;
    for (const path of target.requiredPaths) {
      const file = resolve(newRoot, path);
      if (!within(newRoot, file) || !(await regularFile(file))) {
        complete = false;
        break;
      }
    }
    if (!complete) continue;
    const oldPlugin = join(oldCache, target.name);
    if (!(await realDirectory(oldPlugin))) continue;
    for (const version of await readdir(oldPlugin, { withFileTypes: true })) {
      if (!version.isDirectory() || !safeSegment(version.name)) continue;
      const oldRoot = resolve(oldPlugin, version.name);
      if (!within(oldCache, oldRoot) || !(await realDirectory(oldRoot))) continue;
      const oldMarker =
        (await readJson(join(oldRoot, ".lcode-plugin-seed.json"))) ??
        (await readJson(join(oldRoot, ".zcode-plugin-seed.json")));
      const oldManifest = await readJson(join(oldRoot, ".lcode-plugin", "plugin.json"));
      if (
        !validRetiredMarker(oldMarker, target.name, version.name) ||
        !isRecord(oldManifest) ||
        oldManifest.name !== target.name ||
        oldManifest.version !== version.name ||
        !isRecord(oldManifest.author) ||
        !["Lemon", "Z.ai"].includes(String(oldManifest.author.name))
      ) {
        continue;
      }
      const nextPlugins = state.plugins.filter((record) => resolve(record.installPath) !== oldRoot);
      if (nextPlugins.length !== state.plugins.length) {
        state.plugins = nextPlugins;
        await saveInstalledPlugins(storageRoot, state);
      }
      await rm(oldRoot, { recursive: true, force: true });
      removed.push(oldRoot);
    }
    await removeEmptyDirectory(oldPlugin);
  }
  await removeEmptyDirectory(oldCache);
  return removed;
}

async function removeEmptyDirectory(path: string): Promise<void> {
  try {
    await rmdir(path);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw error;
    }
  }
}

function safeSegment(value: string): boolean {
  return /^[a-z0-9][a-z0-9._-]*$/iu.test(value);
}
function within(root: string, path: string): boolean {
  const part = relative(root, path);
  return Boolean(part) && part !== ".." && !part.startsWith(`..${sep}`);
}
function validCurrentMarker(
  marker: unknown,
  name: string,
  version: string,
): marker is Record<string, unknown> {
  return (
    isRecord(marker) &&
    marker.marketplace === LCODE_OFFICIAL_PLUGIN_MARKETPLACE &&
    marker.plugin === name &&
    marker.pluginVersion === version &&
    (marker.source === "filesystem" || marker.source === "sea")
  );
}
function validRetiredMarker(
  marker: unknown,
  name: string,
  version: string,
): marker is Record<string, unknown> {
  return (
    isRecord(marker) &&
    (marker.marketplace === RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID ||
      marker.marketplace === LCODE_OFFICIAL_PLUGIN_MARKETPLACE) &&
    marker.plugin === name &&
    marker.pluginVersion === version &&
    (marker.source === "filesystem" || marker.source === "sea")
  );
}
async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}
async function realDirectory(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
async function regularFile(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isFile() && !info.isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
