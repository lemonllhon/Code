#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { resolveDesktopProductIdentity } from "../packages/desktop/scripts/desktop-product-identity.mjs";
import { DIVE_PROTOCOL, DIVE_PROTOCOL_VERSION } from "./build-lcode-dive.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const desktopRoot = resolve(repoRoot, "packages", "desktop");

function normalizeOs(raw) {
  const value = String(raw || "")
    .trim()
    .toLowerCase();
  if (value === "mac" || value === "macos" || value === "darwin" || value === "osx") return "mac";
  if (value === "win" || value === "windows" || value === "win32") return "win";
  if (value === "linux") return "linux";
  throw new Error(`Unsupported os for packaged lcode-dive check: ${raw}`);
}

function normalizeArch(raw) {
  const value = String(raw || "")
    .trim()
    .toLowerCase();
  if (value === "x64" || value === "amd64" || value === "x86_64") return "x64";
  if (value === "arm64" || value === "aarch64") return "arm64";
  throw new Error(`Unsupported arch for packaged lcode-dive check: ${raw}`);
}

export function resolvePackagedDiveBinaryPath(os, arch, env = process.env) {
  const normalizedOs = normalizeOs(os);
  const normalizedArch = normalizeArch(arch);
  const distDir = env.LCODE_DESKTOP_DIST_DIR || "dist";
  const productIdentity = resolveDesktopProductIdentity(env);
  if (normalizedOs === "mac") {
    return resolve(
      desktopRoot,
      distDir,
      normalizedArch === "arm64" ? "mac-arm64" : "mac",
      `${productIdentity.productName}.app`,
      "Contents",
      "Resources",
      "tools",
      "lcode-dive",
      "lcode-dive",
    );
  }
  if (normalizedOs === "win") {
    return resolve(
      desktopRoot,
      distDir,
      normalizedArch === "arm64" ? "win-arm64-unpacked" : "win-unpacked",
      "resources",
      "tools",
      "lcode-dive",
      "lcode-dive.exe",
    );
  }
  return resolve(
    desktopRoot,
    distDir,
    normalizedArch === "arm64" ? "linux-arm64-unpacked" : "linux-unpacked",
    "resources",
    "tools",
    "lcode-dive",
    "lcode-dive",
  );
}

export function verifyPackagedLCodeDive(os, arch, env = process.env) {
  const binaryPath = resolvePackagedDiveBinaryPath(os, arch, env);
  if (!existsSync(binaryPath)) {
    throw new Error(`Packaged lcode-dive binary missing at ${binaryPath}`);
  }
  const result = spawnSync(binaryPath, ["--self-check"], {
    encoding: "utf8",
    env,
    stdio: "pipe",
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(
      `Packaged lcode-dive --self-check failed (${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  let report;
  try {
    report = JSON.parse(String(result.stdout || "").trim());
  } catch (err) {
    throw new Error(
      `Packaged lcode-dive --self-check returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const valid =
    report?.product === "lcode-dive" &&
    report?.protocol === DIVE_PROTOCOL &&
    report?.protocolVersion === DIVE_PROTOCOL_VERSION &&
    report?.hasExecutor === false &&
    report?.hasProviders === false &&
    report?.hasNativeInput === false &&
    report?.hasUpdater === false &&
    report?.offlineReady === true;
  if (!valid) {
    throw new Error(
      `Packaged lcode-dive --self-check failed boundary validation: ${result.stdout}`,
    );
  }
  return { binaryPath, report };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const os = process.argv[2] || process.env.LCODE_TARGET_OS || process.platform;
  const arch = process.argv[3] || process.env.LCODE_TARGET_ARCH || process.arch;
  const { binaryPath, report } = verifyPackagedLCodeDive(os, arch);
  console.log(
    `[verify-packaged-lcode-dive] OK ${binaryPath} (version=${report.version}, protocol=v${report.protocolVersion}, nativeWindow=${report.nativeWindowSupported})`,
  );
}
