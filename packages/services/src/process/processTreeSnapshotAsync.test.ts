import assert from "node:assert/strict";
import test from "node:test";
import { captureExitedRootDescendantsSnapshotAsync } from "./processTreeSnapshotAsync.js";
import type { ProcessIdentity } from "./processTreeTypes.js";

const startedAtMs = Date.parse("2026-10-30T00:00:00.000Z");
const options = {
  ownedProcessStartedAtMs: startedAtMs,
  ownedProcessExitedAtMs: startedAtMs + 1_000,
};
const identity = (pid: number, parentPid: number, createdAtMs: number): ProcessIdentity => ({
  pid,
  parentPid,
  startTime: `windows-utc-us:${BigInt(createdAtMs) * 1_000n}`,
});

test("exited-root capture reuses the supplied Windows observation on every test platform", async () => {
  const child = identity(11, 10, startedAtMs + 10);
  const grandchild = identity(12, 11, startedAtMs + 20);
  const snapshot = await captureExitedRootDescendantsSnapshotAsync(10, options, [
    child,
    grandchild,
    identity(13, 10, startedAtMs - 1),
    identity(14, 10, startedAtMs + 1_000),
    identity(99, 1, startedAtMs + 10),
  ]);
  assert.deepEqual(snapshot, {
    rootPid: 10,
    descendantPids: [11, 12],
    identities: [child, grandchild],
  });
});

test("a supplied observation without descendants preserves the optional snapshot contract", async () => {
  assert.equal(
    await captureExitedRootDescendantsSnapshotAsync(10, options, [
      identity(99, 1, startedAtMs + 10),
    ]),
    undefined,
  );
});
