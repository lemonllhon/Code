#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const CUA_NATIVE_VERSION = "0.1.0";
export const CUA_NATIVE_PROTOCOL = "lcode-cua-native/v2";

const RUST_TARGET_BY_PLATFORM_KEY = Object.freeze({
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "win32-arm64": "aarch64-pc-windows-msvc",
  "win32-x64": "x86_64-pc-windows-msvc",
});

function normalizePlatformAlias(raw) {
  const value = String(raw || "")
    .trim()
    .toLowerCase();
  if (value === "win" || value === "windows" || value === "win32") return "win32";
  if (value === "mac" || value === "macos" || value === "osx" || value === "darwin")
    return "darwin";
  if (value === "linux") return "linux";
  return raw;
}

function normalizeArchAlias(raw) {
  const value = String(raw || "")
    .trim()
    .toLowerCase();
  if (value === "amd64" || value === "x86_64" || value === "x64") return "x64";
  if (value === "aarch64" || value === "arm64") return "arm64";
  return raw;
}

export function resolveCuaNativeTargetPlan({
  platform = process.env.LCODE_TARGET_OS || process.platform,
  arch = process.env.LCODE_TARGET_ARCH || process.arch,
  repoRoot = defaultRepoRoot,
  outputDir,
  rustTriple: explicitRustTriple,
} = {}) {
  const normalizedPlatform = normalizePlatformAlias(platform);
  const normalizedArch = normalizeArchAlias(arch);
  const platformKey = `${normalizedPlatform}-${normalizedArch}`;
  const defaultTriple = RUST_TARGET_BY_PLATFORM_KEY[platformKey];
  const rustTriple = explicitRustTriple ?? defaultTriple;
  if (!rustTriple || !defaultTriple) {
    throw new Error(`Unsupported lcode-cua-native target: ${platformKey}`);
  }
  const binaryName = normalizedPlatform === "win32" ? "lcode-cua-native.exe" : "lcode-cua-native";
  const resolvedOutputDir =
    outputDir ?? join(repoRoot, "packages", "desktop", "bundled-tools", platformKey);
  const bundledDir = join(resolvedOutputDir, "lcode-cua-native");
  return {
    arch: normalizedArch,
    binaryName,
    bundledBinaryPath: join(bundledDir, binaryName),
    bundledDir,
    defaultTriple,
    metaPath: join(bundledDir, ".bundle-meta.json"),
    platform: normalizedPlatform,
    platformKey,
    rustTriple,
  };
}

function hasCargo(env = process.env) {
  const res = spawnSync("cargo", ["--version"], {
    encoding: "utf8",
    env,
    stdio: "pipe",
    windowsHide: true,
  });
  return res.status === 0;
}

export function createCuaNativeBuildEnv(baseEnv, repoRoot, workspaceDir) {
  const home = homedir();
  const cargoHome = baseEnv.CARGO_HOME || join(home, ".cargo");
  const remapFlags = [
    `--remap-path-prefix=${workspaceDir}=/s`,
    `--remap-path-prefix=${repoRoot}=/r`,
    `--remap-path-prefix=${cargoHome}=/c`,
    `--remap-path-prefix=${home}=/h`,
  ];
  const inheritedFlags = baseEnv.CARGO_ENCODED_RUSTFLAGS
    ? baseEnv.CARGO_ENCODED_RUSTFLAGS.split("\x1f").filter(Boolean)
    : baseEnv.RUSTFLAGS
      ? baseEnv.RUSTFLAGS.trim().split(/\s+/u).filter(Boolean)
      : [];
  const nextEnv = {
    ...baseEnv,
    CARGO_ENCODED_RUSTFLAGS: [...inheritedFlags, ...remapFlags].join("\x1f"),
  };
  delete nextEnv.RUSTFLAGS;
  return nextEnv;
}

export function verifyCuaNativeSelfCheckReport(stdout, platform, arch) {
  let report;
  try {
    report = JSON.parse(String(stdout || "").trim());
  } catch (err) {
    throw new Error(
      `lcode-cua-native --self-check returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const ok =
    report?.name === "lcode-cua-native" &&
    report?.protocol === CUA_NATIVE_PROTOCOL &&
    report?.version === CUA_NATIVE_VERSION &&
    (!arch || report.architecture === (arch === "arm64" ? "aarch64" : "x86_64")) &&
    report?.offlineReady === true &&
    report?.ramOnlyReplay === true &&
    Array.isArray(report?.features) &&
    report.features.includes("pointerLease") &&
    report.features.includes("humanYield") &&
    (platform !== "win32" || report.features.includes("liveHumanYield"));
  if (!ok) {
    throw new Error(`lcode-cua-native --self-check manifest invalid: ${stdout}`);
  }
  return report;
}

export async function buildLCodeCuaNative({
  repoRoot = defaultRepoRoot,
  platform = process.env.LCODE_TARGET_OS || process.platform,
  arch = process.env.LCODE_TARGET_ARCH || process.arch,
  outputDir,
  optional = false,
  rustTriple,
  env = process.env,
} = {}) {
  const plan = resolveCuaNativeTargetPlan({ platform, arch, repoRoot, outputDir, rustTriple });
  const workspaceDir = join(repoRoot, "crates", "lcode-cua-native");
  const isHostPlatformArch = plan.platform === process.platform && plan.arch === process.arch;
  const isHostDefaultTriple = isHostPlatformArch && plan.rustTriple === plan.defaultTriple;

  if (!existsSync(join(workspaceDir, "Cargo.toml"))) {
    if (optional) return { skipped: true, reason: "workspace_missing", plan };
    throw new Error(`lcode-cua-native workspace not found at ${workspaceDir}`);
  }

  const hostReleaseCandidate = join(workspaceDir, "target", "release", plan.binaryName);
  const targetReleaseCandidate = join(
    workspaceDir,
    "target",
    plan.rustTriple,
    "release",
    plan.binaryName,
  );

  if (!hasCargo(env)) {
    const existing = [
      targetReleaseCandidate,
      isHostDefaultTriple ? hostReleaseCandidate : null,
    ].find((p) => p && existsSync(p));
    if (!existing) {
      if (optional) {
        console.warn(
          `[build-lcode-cua-native] cargo toolchain not found; skipping optional build for ${plan.platformKey}`,
        );
        return { skipped: true, reason: "cargo_missing", plan };
      }
      throw new Error("Rust `cargo` toolchain is required to build lcode-cua-native");
    }
  } else {
    const baseArgs = isHostDefaultTriple
      ? ["build", "--release", "--locked"]
      : ["build", "--release", "--locked", "--target", plan.rustTriple];
    const buildEnv = createCuaNativeBuildEnv(env, repoRoot, workspaceDir);
    let buildRes =
      env.CI !== "true"
        ? spawnSync("cargo", [...baseArgs, "--offline"], {
            cwd: workspaceDir,
            encoding: "utf8",
            env: buildEnv,
            stdio: "pipe",
            windowsHide: true,
          })
        : { status: 1 };
    if (buildRes.status !== 0) {
      buildRes = spawnSync("cargo", baseArgs, {
        cwd: workspaceDir,
        encoding: "utf8",
        env: buildEnv,
        stdio: "inherit",
        windowsHide: true,
      });
    }
    if (buildRes.status !== 0) {
      if (optional && !isHostDefaultTriple) {
        console.warn(
          `[build-lcode-cua-native] cross-compile failed for ${plan.rustTriple}; skipping optional target`,
        );
        return { skipped: true, reason: "cross_compile_failed", plan };
      }
      throw new Error(`cargo ${baseArgs.join(" ")} failed with status ${buildRes.status}`);
    }
  }

  const builtBinaryPath = isHostDefaultTriple
    ? existsSync(hostReleaseCandidate)
      ? hostReleaseCandidate
      : targetReleaseCandidate
    : targetReleaseCandidate;

  if (!existsSync(builtBinaryPath)) {
    throw new Error(`Expected built lcode-cua-native binary at ${builtBinaryPath}`);
  }

  if (isHostPlatformArch) {
    const check = spawnSync(builtBinaryPath, ["--self-check"], {
      encoding: "utf8",
      env,
      stdio: "pipe",
      windowsHide: true,
    });
    if (check.status !== 0) {
      throw new Error(
        `lcode-cua-native --self-check failed (${check.status}): ${check.stderr || check.stdout}`,
      );
    }
    verifyCuaNativeSelfCheckReport(check.stdout, plan.platform, plan.arch);
  }

  await mkdir(plan.bundledDir, { recursive: true });
  await copyFile(builtBinaryPath, plan.bundledBinaryPath);
  if (plan.platform !== "win32") {
    await chmod(plan.bundledBinaryPath, 0o755);
  }

  const bytes = await readFile(plan.bundledBinaryPath);
  const info = await stat(plan.bundledBinaryPath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const meta = {
    binaryName: plan.binaryName,
    platformKey: plan.platformKey,
    protocol: CUA_NATIVE_PROTOCOL,
    rustTriple: plan.rustTriple,
    sha256,
    size: info.size,
    toolId: "lcode-cua-native",
    version: CUA_NATIVE_VERSION,
  };
  await writeFile(plan.metaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  return { skipped: false, plan, meta };
}

function parseCliArgs(argv, env = process.env) {
  let platform = env.LCODE_TARGET_OS || process.platform;
  let arch = env.LCODE_TARGET_ARCH || process.arch;
  let outputDir;
  let optional = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--optional") {
      optional = true;
    } else if (arg === "--platform" && argv[i + 1]) {
      platform = argv[i + 1];
      i += 1;
    } else if (arg === "--arch" && argv[i + 1]) {
      arch = argv[i + 1];
      i += 1;
    } else if (arg === "--output-dir" && argv[i + 1]) {
      outputDir = resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { platform, arch, outputDir, optional };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  const outcome = await buildLCodeCuaNative(opts);
  if (!outcome.skipped) {
    console.log(
      `[build-lcode-cua-native] staged ${outcome.plan.bundledBinaryPath} (${outcome.meta.size} bytes, sha256=${outcome.meta.sha256.slice(0, 12)}…)`,
    );
  }
}
