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

export const LEMON_SEAL_VERSION = "0.1.0";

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

export function resolveLemonSealTargetPlan({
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
    throw new Error(`Unsupported lcode-lemon-seal target: ${platformKey}`);
  }
  const binaryName = normalizedPlatform === "win32" ? "lcode-lemon-seal.exe" : "lcode-lemon-seal";
  const resolvedOutputDir =
    outputDir ?? join(repoRoot, "packages", "desktop", "bundled-tools", platformKey);
  const bundledDir = join(resolvedOutputDir, "lcode-lemon-seal");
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

export function createHardenedBuildEnv(baseEnv, repoRoot, workspaceDir, isWindowsTarget) {
  const home = homedir();
  const cargoHome = baseEnv.CARGO_HOME || join(home, ".cargo");
  const remapFlags = [
    `--remap-path-prefix=${workspaceDir}=/s`,
    `--remap-path-prefix=${repoRoot}=/r`,
    `--remap-path-prefix=${cargoHome}=/c`,
    `--remap-path-prefix=${home}=/h`,
    ...(isWindowsTarget ? ["-C", "target-feature=+crt-static"] : []),
  ];
  const inheritedFlags = baseEnv.CARGO_ENCODED_RUSTFLAGS
    ? baseEnv.CARGO_ENCODED_RUSTFLAGS.split("\x1f").filter(Boolean)
    : baseEnv.RUSTFLAGS
      ? baseEnv.RUSTFLAGS.trim().split(/\s+/u).filter(Boolean)
      : [];
  // 原因：Windows ARM64（aarch64-pc-windows-msvc）编译 ring 时 cc-rs 调用的是 GNU 驱动风格的 clang 而非 cl.exe，
  // 向 CFLAGS 注入 MSVC 专用的 `/d1trimfile:...` 会被 clang 当作输入文件路径并直接报错退出；且路径含空格时 CFLAGS 按空白切分亦会破坏编译。
  // 修复依据：移除 aws-lc-sys 改用纯 ring（release -DNDEBUG + strip = "symbols"）后 C 目标文件不再嵌入源码路径字符串，
  // 无需污染全局 CFLAGS；Rust 侧统一改用 `\x1f` 分隔的 CARGO_ENCODED_RUSTFLAGS 安全重映射路径。
  const nextEnv = {
    ...baseEnv,
    CARGO_ENCODED_RUSTFLAGS: [...inheritedFlags, ...remapFlags].join("\x1f"),
  };
  delete nextEnv.RUSTFLAGS;
  return nextEnv;
}

export async function buildLCodeLemonSeal({
  repoRoot = defaultRepoRoot,
  platform = process.env.LCODE_TARGET_OS || process.platform,
  arch = process.env.LCODE_TARGET_ARCH || process.arch,
  outputDir,
  optional = false,
  rustTriple,
  env = process.env,
} = {}) {
  const plan = resolveLemonSealTargetPlan({ platform, arch, repoRoot, outputDir, rustTriple });
  const workspaceDir = join(repoRoot, "crates", "lcode-lemon-seal");
  const isHostPlatformArch = plan.platform === process.platform && plan.arch === process.arch;
  const isHostDefaultTriple = isHostPlatformArch && plan.rustTriple === plan.defaultTriple;

  if (!existsSync(join(workspaceDir, "Cargo.toml"))) {
    if (optional) return { skipped: true, reason: "workspace_missing", plan };
    throw new Error(`lcode-lemon-seal workspace not found at ${workspaceDir}`);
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
          `[build-lcode-lemon-seal] cargo toolchain not found; skipping optional build for ${plan.platformKey}`,
        );
        return { skipped: true, reason: "cargo_missing", plan };
      }
      throw new Error("Rust `cargo` toolchain is required to build lcode-lemon-seal");
    }
  } else {
    const args = isHostDefaultTriple
      ? ["build", "--release"]
      : ["build", "--release", "--target", plan.rustTriple];
    const buildEnv = createHardenedBuildEnv(
      env,
      repoRoot,
      workspaceDir,
      plan.rustTriple.includes("windows-msvc"),
    );
    const buildRes = spawnSync("cargo", args, {
      cwd: workspaceDir,
      encoding: "utf8",
      env: buildEnv,
      stdio: "inherit",
      windowsHide: true,
    });
    if (buildRes.status !== 0) {
      if (optional && !isHostDefaultTriple) {
        console.warn(
          `[build-lcode-lemon-seal] cross-compile failed for ${plan.rustTriple}; skipping optional target`,
        );
        return { skipped: true, reason: "cross_compile_failed", plan };
      }
      throw new Error(`cargo ${args.join(" ")} failed with status ${buildRes.status}`);
    }
  }

  const builtBinaryPath = isHostDefaultTriple
    ? existsSync(hostReleaseCandidate)
      ? hostReleaseCandidate
      : targetReleaseCandidate
    : targetReleaseCandidate;

  if (!existsSync(builtBinaryPath)) {
    throw new Error(`Expected built lcode-lemon-seal binary at ${builtBinaryPath}`);
  }

  if (isHostPlatformArch) {
    const doctor = spawnSync(builtBinaryPath, ["--doctor"], {
      encoding: "utf8",
      env,
      stdio: "pipe",
      windowsHide: true,
    });
    if (doctor.status !== 0) {
      throw new Error(
        `lcode-lemon-seal --doctor failed (${doctor.status}): ${doctor.stderr || doctor.stdout}`,
      );
    }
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
    rustTriple: plan.rustTriple,
    sha256,
    size: info.size,
    toolId: "lcode-lemon-seal",
    version: LEMON_SEAL_VERSION,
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
  const outcome = await buildLCodeLemonSeal(opts);
  if (!outcome.skipped) {
    console.log(
      `[build-lcode-lemon-seal] staged ${outcome.plan.bundledBinaryPath} (${outcome.meta.size} bytes, sha256=${outcome.meta.sha256.slice(0, 12)}…)`,
    );
  }
}
