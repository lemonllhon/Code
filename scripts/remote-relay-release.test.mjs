import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRemoteReleaseFixture } from "./remote-release-assets.fixture.mjs";
import { stageRemoteReleaseAssets } from "./stage-remote-release-assets.mjs";
import {
  REMOTE_RELAY_MANIFEST_FILENAME,
  remoteRelayBundleFileName,
  stageRemoteRelayReleaseAssets,
  verifyRemoteRelayReleaseAssets,
} from "./stage-remote-relay-release.mjs";
import { expectedArtifactNames, verifyCollectedArtifacts } from "./stage-release-artifacts.mjs";

test("self-hosted remote relay staging builds deterministic bundle, strips sourcemaps, and integrates with combined release gate", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-relay-release-test-"));
  const version = "6.6.20";
  try {
    const webDist = join(root, "web-dist");
    await mkdir(join(webDist, "assets"), { recursive: true });
    await writeFile(
      join(webDist, "index.html"),
      "<!doctype html><html><body>relay-web</body></html>",
    );
    await writeFile(join(webDist, "assets", "app-abc123.js"), "console.log('ok');");
    await writeFile(join(webDist, "assets", "app-abc123.js.map"), '{"version":3}');

    const outA = join(root, "out-a");
    const outB = join(root, "out-b");
    const stagedA = await stageRemoteRelayReleaseAssets({
      version,
      webDistDir: webDist,
      outputDir: outA,
      includeNotices: false,
    });
    const stagedB = await stageRemoteRelayReleaseAssets({
      version,
      webDistDir: webDist,
      outputDir: outB,
      includeNotices: false,
    });

    assert.deepEqual(stagedA, [REMOTE_RELAY_MANIFEST_FILENAME, remoteRelayBundleFileName(version)]);
    assert.deepEqual(stagedB, stagedA);

    const manifestA = JSON.parse(
      await readFile(join(outA, REMOTE_RELAY_MANIFEST_FILENAME), "utf8"),
    );
    const manifestB = JSON.parse(
      await readFile(join(outB, REMOTE_RELAY_MANIFEST_FILENAME), "utf8"),
    );
    assert.deepEqual(
      manifestA,
      manifestB,
      "连续两次构建的自建网关包 SHA-256 与清单必须完全确定性一致",
    );

    // 篡改包字节后校验必须失败
    const tamperedDir = join(root, "tampered");
    await mkdir(tamperedDir, { recursive: true });
    await writeFile(join(tamperedDir, REMOTE_RELAY_MANIFEST_FILENAME), JSON.stringify(manifestA));
    await writeFile(join(tamperedDir, remoteRelayBundleFileName(version)), "corrupted");
    await assert.rejects(
      verifyRemoteRelayReleaseAssets({ version, directory: tamperedDir }),
      /size|SHA-256/iu,
    );

    // 与桌面 6 平台安装包 + 4 平台 SSH 远端运行时的联合发行门禁兼容校验
    const combinedDir = join(root, "combined-release");
    const remoteFixture = await createRemoteReleaseFixture(root, version);
    await stageRemoteReleaseAssets({
      version,
      sourceDir: remoteFixture.sourceDir,
      outputDir: combinedDir,
    });
    await stageRemoteRelayReleaseAssets({
      version,
      webDistDir: webDist,
      outputDir: combinedDir,
      includeNotices: false,
    });
    const installers = ["mac", "win", "linux"].flatMap((os) =>
      ["x64", "arm64"].flatMap((arch) => expectedArtifactNames(version, os, arch)),
    );
    for (const name of installers) {
      await writeFile(join(combinedDir, name), name);
    }

    const verifiedAll = await verifyCollectedArtifacts({
      version,
      directory: combinedDir,
      remoteAssets: true,
      remoteRelayAssets: true,
    });
    assert.ok(verifiedAll.includes(REMOTE_RELAY_MANIFEST_FILENAME));
    assert.ok(verifiedAll.includes(remoteRelayBundleFileName(version)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
