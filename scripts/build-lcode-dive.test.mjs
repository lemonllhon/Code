import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  buildLCodeDive,
  createDiveBuildEnv,
  DIVE_PROTOCOL,
  DIVE_PROTOCOL_VERSION,
  resolveDiveTargetPlan,
} from "./build-lcode-dive.mjs";
import { resolvePackagedDiveBinaryPath } from "./verify-packaged-lcode-dive.mjs";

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
  assert.equal(meta.protocol, DIVE_PROTOCOL);
  assert.equal(meta.protocolVersion, DIVE_PROTOCOL_VERSION);
  assert.match(meta.sha256, /^[a-f0-9]{64}$/u);
  assert.ok(meta.size > 100_000);
});
