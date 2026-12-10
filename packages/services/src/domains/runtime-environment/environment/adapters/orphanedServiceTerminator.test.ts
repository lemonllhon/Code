import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProcessIdentity } from "#src/foundation/process/processTreeTypes.js";
import {
  createOrphanedServiceTerminator as createTerminator,
  type OrphanedServiceTerminatorOptions,
  type OrphanedSurvivorCheck,
} from "./orphanedServiceTerminator.js";

// 根因：只替换 taskkill 不能隔离 POSIX 的 process.kill；所有用例都注入终止操作和平台。
function createOrphanedServiceTerminator(options: OrphanedServiceTerminatorOptions = {}) {
  return createTerminator({
    platform: "win32",
    killIdentity: async () => assert.fail("unexpected process termination"),
    ...options,
  });
}

const identity = (pid: number, startTime: string): ProcessIdentity => ({
  parentPid: 1,
  pid,
  startTime,
});

const params = (receipt: {
  pid?: number;
  startedAt: string;
  tree?: ReadonlyArray<ProcessIdentity>;
}) => ({
  environmentId: "e".repeat(32),
  serviceId: "dev-server",
  generation: 3,
  receipt,
});

const noStragglers = {
  isRootPresent: async (): Promise<{ kind: "absent" }> => ({ kind: "absent" }),
  captureExitedRootDescendants: async (): Promise<OrphanedSurvivorCheck> => ({
    kind: "available",
    survivors: [],
  }),
};

test("settles immediately when no persisted identity is alive", async () => {
  const kills: number[] = [];
  const terminator = createOrphanedServiceTerminator({
    ...noStragglers,
    verifyIdentities: async () => ({ kind: "available", survivors: [] }),
    killIdentity: async ({ pid }) => {
      kills.push(pid);
    },
  });
  const outcome = await terminator(
    params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z", tree: [identity(10, "s1")] }),
  );
  assert.equal(outcome.settled, true);
  assert.deepEqual(kills, []);
});

for (const platform of ["win32", "darwin", "linux"] as const) {
  test(`terminates only exact identity survivors with isolated ${platform} operations`, async () => {
    const kills: number[] = [];
    let alive = [identity(10, "s1"), identity(11, "s2"), identity(99, "foreign")];
    const terminator = createOrphanedServiceTerminator({
      platform,
      ...noStragglers,
      verifyIdentities: async (persisted) => ({
        kind: "available",
        survivors: persisted.filter((candidate) =>
          alive.some(
            (entry) => entry.pid === candidate.pid && entry.startTime === candidate.startTime,
          ),
        ),
      }),
      killIdentity: async ({ pid }) => {
        kills.push(pid);
        alive = alive.filter((entry) => entry.pid !== pid);
      },
    });
    const outcome = await terminator(
      params({
        pid: 10,
        startedAt: "2026-10-30T00:00:00.000Z",
        tree: [identity(10, "s1"), identity(11, "s2")],
      }),
    );
    assert.equal(outcome.settled, true);
    assert.deepEqual(
      [...kills].sort((a, b) => a - b),
      [10, 11],
    );
  });
}

test("stays blocked when survivors cannot be confirmed dead", async () => {
  const terminator = createOrphanedServiceTerminator({
    stopTimeoutMs: 30,
    ...noStragglers,
    verifyIdentities: async (persisted) => ({
      kind: "available",
      survivors: [...persisted],
    }),
    killIdentity: async () => {},
  });
  const outcome = await terminator(
    params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z", tree: [identity(10, "s1")] }),
  );
  assert.equal(outcome.settled, false);
  assert.deepEqual(outcome.remainingPids, [10]);
});

test("process table verification failure stays blocked without killing", async () => {
  const kills: number[] = [];
  const terminator = createOrphanedServiceTerminator({
    verifyIdentities: async (): Promise<OrphanedSurvivorCheck> => ({ kind: "unavailable" }),
    killIdentity: async ({ pid }) => {
      kills.push(pid);
    },
  });
  const outcome = await terminator(
    params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z", tree: [identity(10, "s1")] }),
  );
  assert.equal(outcome.settled, false);
  assert.match(outcome.reason ?? "", /verification is unavailable/);
  assert.deepEqual(kills, []);
});

test("legacy descendants alone cannot prove that a disconnected service tree exited", async () => {
  const kills: number[] = [];
  let alive = [identity(20, "w1")];
  const terminator = createOrphanedServiceTerminator({
    isRootPresent: async () => ({ kind: "absent" }),
    captureExitedRootDescendants: async (rootPid, startedAtMs) => {
      assert.equal(rootPid, 25552);
      assert.ok(Number.isFinite(startedAtMs));
      return { kind: "available", survivors: [...alive] };
    },
    verifyIdentities: async (persisted) => ({
      kind: "available",
      survivors: persisted.filter((candidate) =>
        alive.some((entry) => entry.pid === candidate.pid),
      ),
    }),
    killIdentity: async ({ pid }) => {
      kills.push(pid);
      alive = alive.filter((entry) => entry.pid !== pid);
    },
  });
  const outcome = await terminator(params({ pid: 25552, startedAt: "2026-10-29T16:44:19.000Z" }));
  assert.equal(outcome.settled, false);
  assert.match(outcome.reason ?? "", /no verifiable process identity/);
  assert.deepEqual(kills, []);
});

test("legacy receipt with a present root refuses takeover without a verifiable identity", async () => {
  const kills: number[] = [];
  const terminator = createOrphanedServiceTerminator({
    isRootPresent: async () => ({ kind: "present" }),
    captureExitedRootDescendants: async () => {
      throw new Error("must not walk descendants while the root exists");
    },
    killIdentity: async ({ pid }) => {
      kills.push(pid);
    },
  });
  const outcome = await terminator(params({ pid: 25552, startedAt: "2026-10-29T16:44:19.000Z" }));
  assert.equal(outcome.settled, false);
  assert.match(outcome.reason ?? "", /no verifiable process identity/);
  assert.deepEqual(kills, []);
});

test("legacy receipt without a parseable start time or pid refuses takeover", async () => {
  const terminator = createOrphanedServiceTerminator({
    isRootPresent: async () => ({ kind: "absent" }),
  });
  const outcome = await terminator(params({ startedAt: "not-a-date" }));
  assert.equal(outcome.settled, false);
  assert.match(outcome.reason ?? "", /no verifiable process identity/);
});

test("primary path with an absent root also collects lifecycle-window stragglers", async () => {
  const kills: number[] = [];
  let alive = [identity(10, "s1"), identity(30, "w2")];
  const terminator = createOrphanedServiceTerminator({
    verifyIdentities: async (persisted) => ({
      kind: "available",
      survivors: persisted.filter((candidate) =>
        alive.some(
          (entry) => entry.pid === candidate.pid && entry.startTime === candidate.startTime,
        ),
      ),
    }),
    isRootPresent: async () => ({ kind: "absent" }),
    captureExitedRootDescendants: async () => ({
      kind: "available",
      survivors: [identity(30, "w2")],
    }),
    killIdentity: async ({ pid }) => {
      kills.push(pid);
      alive = alive.filter((entry) => entry.pid !== pid);
    },
  });
  const outcome = await terminator(
    params({
      pid: 10,
      startedAt: "2026-10-30T00:00:00.000Z",
      tree: [identity(10, "s1")],
    }),
  );
  assert.equal(outcome.settled, true);
  assert.deepEqual(
    [...kills].sort((a, b) => a - b),
    [10, 30],
  );
});

for (const tree of [undefined, [identity(10, "s1")]]) {
  test(`descendant observation unavailable cannot prove exit (${tree ? "persisted" : "legacy"})`, async () => {
    const terminator = createOrphanedServiceTerminator({
      ...noStragglers,
      verifyIdentities: async () => ({ kind: "available", survivors: [] }),
      captureExitedRootDescendants: async () => ({ kind: "unavailable" }),
    });
    const outcome = await terminator(
      params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z", tree }),
    );
    assert.equal(outcome.settled, false);
    assert.match(
      outcome.reason ?? "",
      tree ? /verification is unavailable/ : /no verifiable process identity/,
    );
  });
}

test("an empty legacy descendant set cannot prove exit after an intermediate parent disappeared", async () => {
  const terminator = createOrphanedServiceTerminator(noStragglers);
  assert.equal(
    (await terminator(params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z" }))).settled,
    false,
  );
});

test("a missing Windows root observation cannot prove persisted tree exit", async () => {
  const terminator = createOrphanedServiceTerminator({
    verifyIdentities: async () => ({ kind: "available", survivors: [] }),
    isRootPresent: async () => ({ kind: "unavailable" }),
  });
  assert.equal(
    (
      await terminator(
        params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z", tree: [identity(10, "s1")] }),
      )
    ).settled,
    false,
  );
});

test("identity reused during descendant observation is never terminated", async () => {
  let reused = false;
  const terminator = createOrphanedServiceTerminator({
    ...noStragglers,
    verifyIdentities: async () => ({
      kind: "available",
      survivors: reused ? [] : [identity(10, "s1")],
    }),
    captureExitedRootDescendants: async () => {
      reused = true;
      return { kind: "available", survivors: [] };
    },
  });
  const result = await terminator(
    params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z", tree: [identity(10, "s1")] }),
  );
  assert.equal(result.settled, true);
});

test("each serial termination rechecks identity after the previous kill", async () => {
  let alive = [identity(10, "s1"), identity(11, "s2")];
  const kills: number[] = [];
  const terminator = createOrphanedServiceTerminator({
    ...noStragglers,
    verifyIdentities: async (candidates) => ({
      kind: "available",
      survivors: candidates.filter((candidate) =>
        alive.some(
          (entry) => entry.pid === candidate.pid && entry.startTime === candidate.startTime,
        ),
      ),
    }),
    killIdentity: async ({ pid }) => {
      kills.push(pid);
      alive = [identity(11, "reused")];
    },
  });
  const result = await terminator(
    params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z", tree: alive }),
  );
  assert.equal(result.settled, true);
  assert.deepEqual(kills, [10]);
});

test("unavailable pre-kill identity check blocks without terminating", async () => {
  let checks = 0;
  const terminator = createOrphanedServiceTerminator({
    ...noStragglers,
    verifyIdentities: async (candidates) =>
      ++checks === 1 ? { kind: "available", survivors: [...candidates] } : { kind: "unavailable" },
  });
  const result = await terminator(
    params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z", tree: [identity(10, "s1")] }),
  );
  assert.equal(result.settled, false);
  assert.match(result.reason ?? "", /verification is unavailable/);
});

for (const platform of ["darwin", "linux"] as const) {
  test(`legacy receipt remains unverified on ${platform}`, async () => {
    const terminator = createOrphanedServiceTerminator({ platform });
    const result = await terminator(params({ pid: 10, startedAt: "2026-10-30T00:00:00.000Z" }));
    assert.equal(result.settled, false);
    assert.match(result.reason ?? "", /no verifiable process identity/);
  });
}
