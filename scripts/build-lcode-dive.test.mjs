import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import {
  buildLCodeDive,
  createDiveBuildEnv,
  DIVE_PROTOCOL,
  DIVE_PROTOCOL_VERSION,
  DIVE_VERSION,
  verifyDiveSelfCheckReport,
  resolveDiveTargetPlan,
} from "./build-lcode-dive.mjs";
import {
  buildLCodeCuaNative,
  CUA_NATIVE_PROTOCOL,
  CUA_NATIVE_VERSION,
  verifyCuaNativeSelfCheckReport,
  resolveCuaNativeTargetPlan,
} from "./build-lcode-cua-native.mjs";
import {
  resolvePackagedDiveBinaryPath,
  verifyPackagedLCodeDive,
  resolvePackagedNativeBinaryPath,
} from "./verify-packaged-lcode-dive.mjs";

test("the desktop release manifest and build match the Rust package version", async () => {
  const manifest = JSON.parse(
    await readFile(
      new URL("../packages/desktop/resources/lcode-dive-release.json", import.meta.url),
      "utf8",
    ),
  );
  const cargo = await readFile(new URL("../crates/lcode-dive/Cargo.toml", import.meta.url), "utf8");
  const packageSection = cargo.split(/^\[package\]\s*$/mu)[1]?.split(/^\[/mu)[0];
  const version = packageSection?.match(/^version\s*=\s*"([^"]+)"/mu)?.[1];
  assert.ok(version);
  assert.equal(manifest.product, "lcode-dive");
  assert.equal(manifest.version, version);
  assert.equal(DIVE_VERSION, version);
  assert.equal(manifest.protocol, DIVE_PROTOCOL);
  assert.equal(manifest.protocolVersion, DIVE_PROTOCOL_VERSION);
});

test("resolveDiveTargetPlan maps platform aliases and creates path-remapped build env", () => {
  const winPlan = resolveDiveTargetPlan({ platform: "win", arch: "amd64" });
  assert.equal(winPlan.platformKey, "win32-x64");
  assert.equal(winPlan.binaryName, "lcode-dive.exe");
  assert.equal(winPlan.rustTriple, "x86_64-pc-windows-msvc");

  const macPlan = resolveDiveTargetPlan({ platform: "mac", arch: "arm64" });
  assert.equal(macPlan.platformKey, "darwin-arm64");
  assert.equal(macPlan.binaryName, "lcode-dive");

  const buildEnv = createDiveBuildEnv({}, "/repo", "/repo/crates/lcode-dive");
  assert.match(buildEnv.CARGO_ENCODED_RUSTFLAGS, /--remap-path-prefix=\/repo=\/r/);
});

test("resolvePackagedDiveBinaryPath covers all six release targets and desktop-release workflow checks lcode-dive", async () => {
  assert.match(
    resolvePackagedDiveBinaryPath("win", "x64"),
    /win-unpacked[/\\]resources[/\\]tools[/\\]lcode-dive[/\\]lcode-dive\.exe$/u,
  );
  assert.match(
    resolvePackagedDiveBinaryPath("win", "arm64"),
    /win-arm64-unpacked[/\\]resources[/\\]tools[/\\]lcode-dive[/\\]lcode-dive\.exe$/u,
  );
  assert.match(
    resolvePackagedDiveBinaryPath("mac", "arm64"),
    /mac-arm64[/\\].+\.app[/\\]Contents[/\\]Resources[/\\]tools[/\\]lcode-dive[/\\]lcode-dive$/u,
  );
  assert.match(
    resolvePackagedDiveBinaryPath("mac", "x64"),
    /mac[/\\].+\.app[/\\]Contents[/\\]Resources[/\\]tools[/\\]lcode-dive[/\\]lcode-dive$/u,
  );
  assert.match(
    resolvePackagedDiveBinaryPath("linux", "x64"),
    /linux-unpacked[/\\]resources[/\\]tools[/\\]lcode-dive[/\\]lcode-dive$/u,
  );
  assert.match(
    resolvePackagedDiveBinaryPath("linux", "arm64"),
    /linux-arm64-unpacked[/\\]resources[/\\]tools[/\\]lcode-dive[/\\]lcode-dive$/u,
  );

  const workflow = await readFile(
    resolve(import.meta.dirname, "../.github/workflows/desktop-release.yml"),
    "utf8",
  );
  assert.match(workflow, /cargo test --manifest-path crates\/lcode-dive\/Cargo\.toml --locked/u);
  assert.match(workflow, /node scripts\/verify-packaged-lcode-dive\.mjs/u);
});

test("buildLCodeDive stages verified host binary and bundle metadata into isolated outputDir", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "lcode-dive-stage-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));

  const outcome = await buildLCodeDive({
    platform: process.platform,
    arch: process.arch,
    outputDir: outDir,
  });
  assert.equal(outcome.skipped, false);
  assert.equal(existsSync(outcome.plan.bundledBinaryPath), true);
  assert.equal(existsSync(outcome.plan.metaPath), true);

  const meta = JSON.parse(await readFile(outcome.plan.metaPath, "utf8"));
  assert.equal(meta.toolId, "lcode-dive");
  assert.equal(meta.version, DIVE_VERSION);
  const env = { ...process.env, LCODE_DESKTOP_DIST_DIR: outDir };
  const path = resolvePackagedDiveBinaryPath(process.platform, process.arch, env);
  await mkdir(dirname(path), { recursive: true });
  await copyFile(outcome.plan.bundledBinaryPath, path);
  assert.equal(
    verifyPackagedLCodeDive(process.platform, process.arch, env).report.version,
    meta.version,
  );
  assert.equal(meta.protocol, DIVE_PROTOCOL);
  assert.equal(meta.protocolVersion, DIVE_PROTOCOL_VERSION);
  assert.match(meta.sha256, /^[a-f0-9]{64}$/u);
  assert.ok(meta.size > 100_000);
});

test("buildLCodeCuaNative maps targets and stages verified Rust Helper v2 binary into isolated outputDir", async (t) => {
  const winPlan = resolveCuaNativeTargetPlan({ platform: "win", arch: "amd64" });
  assert.equal(winPlan.platformKey, "win32-x64");
  assert.equal(winPlan.binaryName, "lcode-cua-native.exe");

  const outDir = await mkdtemp(join(tmpdir(), "lcode-cua-native-stage-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));

  const outcome = await buildLCodeCuaNative({
    platform: process.platform,
    arch: process.arch,
    outputDir: outDir,
  });
  assert.equal(outcome.skipped, false);
  assert.equal(existsSync(outcome.plan.bundledBinaryPath), true);
  assert.equal(existsSync(outcome.plan.metaPath), true);

  const meta = JSON.parse(await readFile(outcome.plan.metaPath, "utf8"));
  assert.equal(meta.toolId, "lcode-cua-native");
  assert.equal(meta.protocol, CUA_NATIVE_PROTOCOL);
  assert.match(meta.sha256, /^[a-f0-9]{64}$/u);
  assert.ok(meta.size > 50_000);
});

test("Windows bundles reject stale Dive and native builds without live input detection", () => {
  const dive = {
    product: "lcode-dive",
    version: DIVE_VERSION,
    protocol: DIVE_PROTOCOL,
    protocolVersion: DIVE_PROTOCOL_VERSION,
    hasExecutor: false,
    hasProviders: false,
    hasNativeInput: false,
    hasUpdater: false,
    offlineReady: true,
  };
  assert.deepEqual(verifyDiveSelfCheckReport(JSON.stringify(dive)), dive);
  assert.throws(
    () => verifyDiveSelfCheckReport(JSON.stringify({ ...dive, version: "0.3.0" })),
    (error) =>
      error.message.includes("version mismatch") &&
      error.message.includes(DIVE_VERSION) &&
      error.message.includes("0.3.0"),
  );
  for (const key of [
    "hasExecutor",
    "hasProviders",
    "hasNativeInput",
    "hasUpdater",
    "offlineReady",
  ]) {
    assert.throws(
      () => verifyDiveSelfCheckReport(JSON.stringify({ ...dive, [key]: !dive[key] })),
      /zero-executor boundary/u,
    );
  }
  assert.throws(
    () => verifyDiveSelfCheckReport(JSON.stringify({ ...dive, protocolVersion: 0 })),
    /protocol/u,
  );
  const native = {
    name: "lcode-cua-native",
    version: CUA_NATIVE_VERSION,
    protocol: CUA_NATIVE_PROTOCOL,
    offlineReady: true,
    ramOnlyReplay: true,
    features: ["pointerLease", "humanYield"],
    architecture: "x86_64",
  };
  assert.throws(() => verifyCuaNativeSelfCheckReport(JSON.stringify(native), "win32"));
  native.features.push("liveHumanYield");
  assert.throws(() => verifyCuaNativeSelfCheckReport(JSON.stringify(native), "win32", "arm64"));
  assert.deepEqual(verifyCuaNativeSelfCheckReport(JSON.stringify(native), "win32"), native);
  for (const arch of ["x64", "arm64"]) {
    const unpacked = arch === "arm64" ? "win-arm64-unpacked" : "win-unpacked";
    assert.ok(
      resolvePackagedNativeBinaryPath("win", arch).endsWith(
        join(unpacked, "resources", "tools", "lcode-cua-native", "lcode-cua-native.exe"),
      ),
    );
  }
});
