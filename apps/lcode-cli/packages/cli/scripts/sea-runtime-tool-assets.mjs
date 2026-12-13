import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { EXECD_VERSION } from "../../../../../scripts/build-lcode-execd.mjs";
import { LEMON_SEAL_VERSION } from "../../../../../scripts/build-lcode-lemon-seal.mjs";
import {
  NATIVE_SEARCH_TOOL_VERSIONS,
  resolveNativeSearchReleasePlan,
} from "../../../../../scripts/native-search-tools-config.mjs";
import { targetParts } from "./sea-targets.mjs";
import { readNativeSearchNotices } from "../../../../../scripts/third-party-notices.mjs";

const seaRuntimeToolAssetPrefix = "lcode-runtime-tools/";
const seaRuntimeToolManifestAssetKey = `${seaRuntimeToolAssetPrefix}manifest.json`;

const binaryNames = Object.freeze({
  bfs: "bfs",
  ripgrep: "rg",
  ugrep: "ugrep",
});

export const collectSeaRuntimeToolAssets = async ({ root, stagingDirectory, target }) => {
  const { arch, releasePlatform } = targetParts(target);
  const releasePlan = resolveNativeSearchReleasePlan({
    arch,
    platform: releasePlatform,
  });
  const toolIds = [...releasePlan.runtimeToolIds].sort();
  const tools = [];
  const assets = {};

  await rm(stagingDirectory, {
    force: true,
    recursive: true,
  });

  for (const toolId of toolIds) {
    const binaryName = `${binaryNames[toolId]}${releasePlan.platform === "win32" ? ".exe" : ""}`;
    const sourcePath = resolve(
      root,
      "packages",
      "desktop",
      "bundled-tools",
      releasePlan.platformKey,
      toolId,
      binaryName,
    );
    const sourceStat = await readRequiredBinaryStat(sourcePath, target, toolId);
    const bytes = await readFile(sourcePath);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const assetKey = `${seaRuntimeToolAssetPrefix}${toolId}/${sha256}/${binaryName}`;
    const version = NATIVE_SEARCH_TOOL_VERSIONS[toolId];

    assets[assetKey] = sourcePath;
    tools.push({
      binaryName,
      id: toolId,
      sha256,
      size: sourceStat.size,
      version,
    });
  }

  const execdBinaryName = `lcode-execd${releasePlan.platform === "win32" ? ".exe" : ""}`;
  const execdSourcePath = resolve(
    root,
    "packages",
    "desktop",
    "bundled-tools",
    releasePlan.platformKey,
    "lcode-execd",
    execdBinaryName,
  );
  if (existsSync(execdSourcePath)) {
    const execdStat = await stat(execdSourcePath);
    if (execdStat.isFile()) {
      const execdBytes = await readFile(execdSourcePath);
      const execdSha256 = createHash("sha256").update(execdBytes).digest("hex");
      const execdAssetKey = `${seaRuntimeToolAssetPrefix}lcode-execd/${execdSha256}/${execdBinaryName}`;
      assets[execdAssetKey] = execdSourcePath;
      tools.push({
        binaryName: execdBinaryName,
        id: "lcode-execd",
        sha256: execdSha256,
        size: execdStat.size,
        version: EXECD_VERSION,
      });
    }
  }

  const lemonSealBinaryName = `lcode-lemon-seal${releasePlan.platform === "win32" ? ".exe" : ""}`;
  const lemonSealSourcePath = resolve(
    root,
    "packages",
    "desktop",
    "bundled-tools",
    releasePlan.platformKey,
    "lcode-lemon-seal",
    lemonSealBinaryName,
  );
  if (existsSync(lemonSealSourcePath)) {
    const sealStat = await stat(lemonSealSourcePath);
    if (sealStat.isFile()) {
      const sealBytes = await readFile(lemonSealSourcePath);
      const sealSha256 = createHash("sha256").update(sealBytes).digest("hex");
      const sealAssetKey = `${seaRuntimeToolAssetPrefix}lcode-lemon-seal/${sealSha256}/${lemonSealBinaryName}`;
      assets[sealAssetKey] = lemonSealSourcePath;
      tools.push({
        binaryName: lemonSealBinaryName,
        id: "lcode-lemon-seal",
        sha256: sealSha256,
        size: sealStat.size,
        version: LEMON_SEAL_VERSION,
      });
    }
  }

  const manifest = {
    target,
    tools,
    version: 1,
  };
  const manifestPath = resolve(stagingDirectory, "manifest.json");
  await mkdir(stagingDirectory, {
    recursive: true,
  });
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  assets[seaRuntimeToolManifestAssetKey] = manifestPath;
  const legal = await readNativeSearchNotices(root);
  for (const [name, bytes] of [
    ["THIRD-PARTY-NOTICES.txt", legal.bytes],
    ["SOURCES.json", await readFile(resolve(root, "third-party/native-search/sources.json"))],
  ]) {
    const file = resolve(stagingDirectory, name);
    await writeFile(file, bytes);
    assets[`${seaRuntimeToolAssetPrefix}${name}`] = file;
  }

  return {
    assets,
    manifest,
  };
};

async function readRequiredBinaryStat(sourcePath, target, toolId) {
  try {
    const sourceStat = await stat(sourcePath);
    if (sourceStat.isFile()) return sourceStat;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  throw new Error(
    `Missing SEA runtime tool ${toolId} for ${target}: ${sourcePath}. ` +
      "Prepare the target runtime assets before building the SEA binary.",
  );
}
