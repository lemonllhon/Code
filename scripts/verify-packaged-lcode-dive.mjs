#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { resolveDesktopProductIdentity } from "../packages/desktop/scripts/desktop-product-identity.mjs";
import { verifyCuaNativeSelfCheckReport } from "./build-lcode-cua-native.mjs";
import { verifyDiveSelfCheckReport } from "./build-lcode-dive.mjs";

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

export function resolvePackagedNativeBinaryPath(os, arch, env = process.env) {
  const tools = dirname(dirname(resolvePackagedDiveBinaryPath(os, arch, env)));
  const name = normalizeOs(os) === "win" ? "lcode-cua-native.exe" : "lcode-cua-native";
  return resolve(tools, "lcode-cua-native", name);
}

function runSelfCheck(binaryPath, env) {
  if (!existsSync(binaryPath)) throw new Error("Missing packaged binary " + binaryPath);
  const result = spawnSync(binaryPath, ["--self-check"], {
    encoding: "utf8",
    env,
    stdio: "pipe",
    windowsHide: true,
    timeout: 10000,
  });
  if (result.status !== 0) {
    throw new Error(
      "Packaged --self-check failed for " +
        binaryPath +
        ": " +
        (result.error?.message || result.stderr || result.stdout),
    );
  }
  return result.stdout;
}

export function verifyPackagedLCodeDive(os, arch, env = process.env) {
  const binaryPath = resolvePackagedDiveBinaryPath(os, arch, env);
  const report = verifyDiveSelfCheckReport(runSelfCheck(binaryPath, env));
  return { binaryPath, report };
}

export function verifyPackagedWindowsCua(os, arch, env = process.env) {
  const binaryPath = resolvePackagedNativeBinaryPath(os, arch, env);
  const report = verifyCuaNativeSelfCheckReport(
    runSelfCheck(binaryPath, env),
    "win32",
    normalizeArch(arch),
  );
  return { binaryPath, report };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const os = process.argv[2] || process.env.LCODE_TARGET_OS || process.platform;
  const arch = process.argv[3] || process.env.LCODE_TARGET_ARCH || process.arch;
  if (normalizeOs(os) === "win") {
    const native = verifyPackagedWindowsCua(os, arch);
    console.log("[verify-packaged-lcode-dive] OK " + native.binaryPath);
  }
  const { binaryPath, report } = verifyPackagedLCodeDive(os, arch);
  console.log(
    `[verify-packaged-lcode-dive] OK ${binaryPath} (version=${report.version}, protocol=v${report.protocolVersion}, nativeWindow=${report.nativeWindowSupported})`,
  );
}
