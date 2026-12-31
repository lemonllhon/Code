import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computeFileSha256,
  createDesktopAssistantComponentManager,
} from "./desktopAssistantComponentManager.js";

function makeProbe(versionByFile: Map<string, { version: string; valid: boolean }>) {
  return async (binaryPath: string) => {
    const raw = (await import("node:fs/promises")).readFile(binaryPath, "utf8");
    const tag = (await raw).trim();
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

  // 5. Once idle, if post-upgrade handshake fails, automatically rolls back to v1!
  busy = false;
  handshakePasses = false;
  const rolledBack = await manager.applyDeferredIfIdle(() => busy);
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
