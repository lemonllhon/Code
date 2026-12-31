import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildLCodeDive,
  createDiveBuildEnv,
  DIVE_PROTOCOL,
  DIVE_PROTOCOL_VERSION,
  resolveDiveTargetPlan,
} from "./build-lcode-dive.mjs";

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
