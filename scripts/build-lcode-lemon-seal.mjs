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

export function resolveLemonSealTargetPlan({
  platform = process.platform,
  arch = process.arch,
  repoRoot = defaultRepoRoot,
  outputDir,
  rustTriple: explicitRustTriple,
} = {}) {
  const normalizedPlatform = platform === "win" || platform === "windows" ? "win32" : platform;
  const platformKey = `${normalizedPlatform}-${arch}`;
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
    arch,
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

function createHardenedBuildEnv(baseEnv, repoRoot, workspaceDir, isWindowsTarget) {
  const home = homedir();
  const cargoHome = baseEnv.CARGO_HOME || join(home, ".cargo");
  const remapFlags = [
    `--remap-path-prefix=${workspaceDir}=/s`,
    `--remap-path-prefix=${repoRoot}=/r`,
    `--remap-path-prefix=${cargoHome}=/c`,
    `--remap-path-prefix=${home}=/h`,
    ...(isWindowsTarget ? ["-C", "target-feature=+crt-static"] : []),
  ];
  const existingRustFlags = baseEnv.RUSTFLAGS?.trim();
  const cTrimFlags = isWindowsTarget
    ? `/d1trimfile:${cargoHome}\\ /d1trimfile:${home}\\ /d1trimfile:${repoRoot}\\`
    : `-ffile-prefix-map=${cargoHome}=/c -ffile-prefix-map=${home}=/h -ffile-prefix-map=${repoRoot}=/r`;
  const existingCFlags = baseEnv.CFLAGS?.trim();
  return {
    ...baseEnv,
    RUSTFLAGS: [existingRustFlags, ...remapFlags].filter(Boolean).join(" "),
    CFLAGS: [existingCFlags, cTrimFlags].filter(Boolean).join(" "),
  };
}

export async function buildLCodeLemonSeal({
  repoRoot = defaultRepoRoot,
  platform = process.platform,
  arch = process.arch,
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

function parseCliArgs(argv) {
  let platform = process.platform;
  let arch = process.arch;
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
