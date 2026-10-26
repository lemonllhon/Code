import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FileSharedQuotaCoordinator } from "./api-key-shared-quota.js";

test("shared owner tracks concurrent requests dynamically and reclaims each physical end once", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "dynamic-inflight-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const owners = [
    new FileSharedQuotaCoordinator(directory),
    new FileSharedQuotaCoordinator(directory),
  ];
  const leases = [];
  for (let i = 0; i < 6; i++) {
    const owner = owners[i % owners.length]!;
    const lease = await owner.reserve({
      providerId: "fixture",
      poolId: "team",
      keyId: "same-key",
      maxInFlight: 1,
      request: { attemptId: `attempt-${i}`, scopeKey: `session-${i}`, createdAt: Date.now() },
      windows: [],
    });
    await owner.dispatch(lease);
    leases.push({ owner, lease });
  }
  assert.equal((await owners[0]!.inspect("fixture", "team")).inFlight, leases.length);
  for (const [i, { owner, lease }] of leases.entries()) {
    await owner.finish(lease, "cancelled");
    await owner.finish(lease, "cancelled");
    assert.equal((await owners[0]!.inspect("fixture", "team")).inFlight, leases.length - i - 1);
  }
});
