import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computeFileSha256,
  createDesktopAssistantComponentManager,
} from "./desktopAssistantComponentManager.js";

function makeProbe(versionByFile: Map<string, { version: string; valid: boolean }>) {
  return async (binaryPath: string) => {
    const tag = (await readFile(binaryPath, "utf8")).trim();
    const spec = versionByFile.get(tag) ?? { version: "0.0.0", valid: false };
    if (!spec.valid) {
      return {
        binaryPath: null,
        status: {
          state: "incompatible" as const,
          version: spec.version,
          protocolVersion: 99,
          expectedProtocolVersion: 1 as const,
          binarySource: "bundled" as const,
          offlineReady: false,
          hasExecutor: true,
          checkedAt: 1,
          errorCode: "executor_boundary_violated",
          errorMessage: "Incompatible binary",
        },
        diagnostic: { timestamp: 1, category: "component" as const, code: "incompatible" },
      };
    }
    return {
      binaryPath,
      status: {
        state: "ready" as const,
        version: spec.version,
        protocolVersion: 1,
        expectedProtocolVersion: 1 as const,
        binarySource: "bundled" as const,
        offlineReady: true,
        hasExecutor: false,
        checkedAt: 1,
      },
      diagnostic: { timestamp: 1, category: "component" as const, code: "component_ready" },
    };
  };
}

test("A11 component install verifies SHA-256 & self-check, defers while busy, and auto-rolls back on handshake failure", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-dive-comp-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const pkgV1 = join(root, "pkg-v1.bin");
  const pkgV2 = join(root, "pkg-v2.bin");
  const pkgBad = join(root, "pkg-bad.bin");
  await writeFile(pkgV1, "v1-good", "utf8");
  await writeFile(pkgV2, "v2-good", "utf8");
  await writeFile(pkgBad, "bad-exec", "utf8");

  const v1Sha = await computeFileSha256(pkgV1);
  const v2Sha = await computeFileSha256(pkgV2);

  let handshakePasses = true;
  const manager = createDesktopAssistantComponentManager({
    installRoot: join(root, "managed"),
    probeBinary: makeProbe(
      new Map([
        ["v1-good", { version: "0.1.0", valid: true }],
        ["v2-good", { version: "0.2.0", valid: true }],
        ["bad-exec", { version: "9.9.9", valid: false }],
      ]),
    ),
    verifyHandshake: async () => handshakePasses,
  });

  // 1. SHA-256 mismatch is rejected before touching active slot.
  const badHash = await manager.manage(
    { action: "install", packagePath: pkgV1, expectedSha256: "0".repeat(64) },
    { isBusy: () => false },
  );
  assert.equal(badHash.ok, false);
  assert.equal(badHash.reasonCode, "sha256_mismatch");
  assert.equal(badHash.lifecycle.installedVersion, null);

  // 2. Clean v1 install succeeds.
  const v1Res = await manager.manage(
    { action: "install", packagePath: pkgV1, expectedSha256: v1Sha },
    { isBusy: () => false },
  );
  assert.equal(v1Res.ok, true);
  assert.equal(v1Res.status, "applied");
  assert.equal(v1Res.lifecycle.installedVersion, "0.1.0");

  // 3. Corrupt / executor-violating package fails self-check and preserves v1 active.
  const badPkg = await manager.manage(
    { action: "install", packagePath: pkgBad },
    { isBusy: () => false },
  );
  assert.equal(badPkg.ok, false);
  assert.equal(badPkg.lifecycle.installedVersion, "0.1.0");

  const wrongVersion = await manager.manage(
    { action: "install", packagePath: pkgV2, version: "9.0.0", expectedSha256: v2Sha },
    { isBusy: () => true },
  );
  assert.equal(wrongVersion.reasonCode, "version_mismatch");
  assert.equal(wrongVersion.lifecycle.installedVersion, "0.1.0");
  assert.equal(wrongVersion.lifecycle.pendingUpgradeVersion, null);

  // 4. Upgrading while recording/CUA is busy defers replacement until idle.
  let busy = true;
  const deferred = await manager.manage(
    { action: "install", packagePath: pkgV2, expectedSha256: v2Sha },
    { isBusy: () => busy },
  );
  assert.equal(deferred.ok, true);
  assert.equal(deferred.status, "deferred_busy");
  assert.equal(deferred.lifecycle.installedVersion, "0.1.0");
  assert.equal(deferred.lifecycle.deferredWhileBusy, true);
  assert.equal(deferred.lifecycle.pendingUpgradeVersion, "0.2.0");

  // A bad second request cannot destroy a previously verified pending upgrade.
  const retry = await manager.manage(
    { action: "install", packagePath: pkgV1, version: "9.0.0", expectedSha256: v1Sha },
    { isBusy: () => busy },
  );
  assert.equal(retry.reasonCode, "version_mismatch");
  assert.equal(retry.lifecycle.pendingUpgradeVersion, "0.2.0");
  assert.equal(retry.lifecycle.deferredWhileBusy, true);

  // 5. Once idle, if post-upgrade handshake fails, automatically rolls back to v1!
  busy = false;
  handshakePasses = false;
  const [rolledBack, duplicateFlush] = await Promise.all([
    manager.applyDeferredIfIdle(() => busy),
    manager.applyDeferredIfIdle(() => busy),
  ]);
  assert.equal(duplicateFlush, null);
  assert.equal(rolledBack?.ok, false);
  assert.equal(rolledBack?.status, "rolled_back");
  assert.equal(rolledBack?.reasonCode, "handshake_failed_rolled_back");
  assert.equal(rolledBack?.lifecycle.installedVersion, "0.1.0");

  // 6. When handshake passes, v2 applies and manual rollback back to v1 succeeds.
  handshakePasses = true;
  const v2Applied = await manager.manage(
    { action: "install", packagePath: pkgV2, expectedSha256: v2Sha },
    { isBusy: () => false },
  );
  assert.equal(v2Applied.ok, true);
  assert.equal(v2Applied.lifecycle.installedVersion, "0.2.0");
  assert.equal(v2Applied.lifecycle.rollbackAvailable, true);
  assert.equal(v2Applied.lifecycle.previousVersion, "0.1.0");

  const manualRollback = await manager.manage({ action: "rollback" }, { isBusy: () => false });
  assert.equal(manualRollback.ok, true);
  assert.equal(manualRollback.lifecycle.installedVersion, "0.1.0");
});

test("bundle repair only replaces an existing stale cache and preserves intentional rollbacks and hotfixes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-dive-repair-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const probeBinary = makeProbe(
    new Map([
      ["bundle", { version: "0.2.0", valid: true }],
      ["old", { version: "0.1.0", valid: true }],
      ["different", { version: "0.2.0", valid: true }],
      ["hotfix", { version: "0.3.0", valid: true }],
    ]),
  );
  let handshakes = 0;
  const createManager = () =>
    createDesktopAssistantComponentManager({
      installRoot: join(root, "managed"),
      probeBinary,
      verifyHandshake: async () => {
        handshakes += 1;
        return true;
      },
    });
  let manager = createManager();
  for (const tag of ["bundle", "old", "different", "hotfix"]) {
    await writeFile(join(root, tag), tag);
  }
  const selected = await probeBinary(join(root, "bundle"));
  const install = (tag: string, busy = false) =>
    manager.manage({ action: "install", packagePath: join(root, tag) }, { isBusy: () => busy });
  const sync = (busy = false) => manager.syncBundledCache(selected, () => busy);
  const readActive = () => readFile(manager.activeBinaryPath(), "utf8");
  await sync();
  await assert.rejects(readActive, { code: "ENOENT" });
  await install("old");
  assert.equal((await sync(true)).deferredWhileBusy, true);
  assert.equal(await readActive(), "old");
  assert.equal((await manager.applyDeferredIfIdle(() => false))?.ok, true);
  assert.equal(await readActive(), "bundle");
  await install("different");
  await Promise.all([sync(), sync()]);
  assert.equal(await readActive(), "bundle");
  assert.equal(handshakes, 4);
  assert.equal((await manager.manage({ action: "rollback" }, { isBusy: () => false })).ok, true);
  manager = createManager();
  await sync();
  assert.equal(await readActive(), "different");
  await install("old");
  await install("hotfix", true);
  assert.equal((await sync()).pendingUpgradeVersion, "0.3.0");
  assert.equal(await readActive(), "old");
  assert.equal((await manager.applyDeferredIfIdle(() => false))?.ok, true);
  await sync();
  assert.equal(await readActive(), "hotfix");

  await writeFile(manager.activeBinaryPath(), "corrupt");
  await sync();
  assert.equal(await readActive(), "bundle");
});
