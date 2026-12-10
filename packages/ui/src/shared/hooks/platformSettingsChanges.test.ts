import assert from "node:assert/strict";
import test from "node:test";
import { subscribePlatformSettingsChanges } from "./platformSettingsChanges.js";

function platform() {
  const listeners = new Set<() => void>();
  let disposals = 0;
  return {
    listeners,
    get disposals() {
      return disposals;
    },
    onSettingsChanged(listener: () => void) {
      listeners.add(listener);
      return () => {
        disposals++;
        listeners.delete(listener);
      };
    },
    notify() {
      for (const listener of listeners) listener();
    },
  };
}
test("platform notifications deduplicate sources and release after the final consumer", () => {
  const owner = platform();
  const local = {},
    remote = {};
  let localReads = 0,
    remoteReads = 0;
  const disposers = Array.from({ length: 16 }, () =>
    subscribePlatformSettingsChanges(owner, local, () => {
      localReads++;
    }),
  );
  const disposeRemote = subscribePlatformSettingsChanges(owner, remote, () => {
    remoteReads++;
  });
  assert.equal(owner.listeners.size, 1);
  owner.notify();
  assert.deepEqual([localReads, remoteReads], [1, 1]);
  for (const dispose of disposers) {
    dispose();
    dispose();
  }
  owner.notify();
  assert.deepEqual([localReads, remoteReads], [1, 2]);
  assert.equal(owner.listeners.size, 1);
  disposeRemote();
  disposeRemote();
  assert.equal(owner.listeners.size, 0);
  assert.equal(owner.disposals, 1);
  const dispose = subscribePlatformSettingsChanges(owner, local, () => {
    localReads++;
  });
  owner.notify();
  assert.equal(localReads, 2);
  dispose();
  assert.equal(owner.disposals, 2);
});
test("different platforms keep independent notification lifecycles", () => {
  const first = platform(),
    second = platform(),
    source = {};
  let firstReads = 0,
    secondReads = 0;
  const a = subscribePlatformSettingsChanges(first, source, () => {
    firstReads++;
  });
  const b = subscribePlatformSettingsChanges(second, source, () => {
    secondReads++;
  });
  first.notify();
  assert.deepEqual([firstReads, secondReads], [1, 0]);
  a();
  second.notify();
  assert.deepEqual([firstReads, secondReads], [1, 1]);
  assert.equal(second.listeners.size, 1);
  b();
  subscribePlatformSettingsChanges({}, source, () => assert.fail("unavailable platform"))();
});
