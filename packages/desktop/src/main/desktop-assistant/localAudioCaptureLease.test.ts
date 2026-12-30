import assert from "node:assert/strict";
import test from "node:test";
import { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";

test("app-wide local audio capture lease prevents preemption across two windows and assistant", () => {
  const lease = createLocalAudioCaptureLease();

  const winA = lease.acquire({ holderKind: "window", holderId: "win-1" });
  assert.equal(winA.acquired, true);
  if (!winA.acquired) return;

  // Second main window and assistant are both refused with occupied, never preempting winA.
  const winB = lease.acquire({ holderKind: "window", holderId: "win-2" });
  assert.deepEqual(winB, {
    acquired: false,
    reason: "occupied",
    holderKind: "window",
    holderId: "win-1",
  });
  const assistant = lease.acquire({ holderKind: "assistant", holderId: "dive-1" });
  assert.deepEqual(assistant, {
    acquired: false,
    reason: "occupied",
    holderKind: "window",
    holderId: "win-1",
  });

  // Wrong holder exit cannot release winA's lease.
  assert.equal(lease.releaseByHolder("window", "win-2"), false);
  assert.equal(lease.current()?.leaseId, winA.leaseId);

  // Holder exit releases winA, allowing assistant to acquire generation 2.
  assert.equal(lease.releaseByHolder("window", "win-1"), true);
  const diveGrant = lease.acquire({ holderKind: "assistant", holderId: "dive-1" });
  assert.equal(diveGrant.acquired, true);
  if (!diveGrant.acquired) return;
  assert.equal(diveGrant.generation, winA.generation + 1);

  // Stale release from winA must NEVER clear the newer assistant lease!
  assert.equal(lease.release({ leaseId: winA.leaseId, generation: winA.generation }), false);
  assert.equal(lease.current()?.leaseId, diveGrant.leaseId);

  // Exact lease release succeeds.
  assert.equal(
    lease.release({ leaseId: diveGrant.leaseId, generation: diveGrant.generation }),
    true,
  );
  assert.equal(lease.current(), null);
});
