import assert from "node:assert/strict";
import test from "node:test";
import type { GitRefreshResult } from "@lcode/shared";
import {
  captureGitWorkingTreeSnapshot,
  changedGitPathsSinceSnapshot,
} from "./autoGitWorkingTreeSnapshot.js";

function refreshResult(version?: 1): GitRefreshResult {
  return {
    summary: { isGitAvailable: true, isRepository: true } as GitRefreshResult["summary"],
    identity: null,
    branchComparison: null,
    stagedChanges: [],
    unstagedChanges: [],
    ...(version ? { workingTreeFingerprintVersion: version } : {}),
  };
}

test("negotiated batch snapshots never fetch per-file diffs and retain remote identity", async () => {
  const scopes: unknown[] = [];
  let calls = 0;
  const service = {
    refresh: async () => refreshResult(1),
    getDiff: async () => {
      throw new Error("must not fetch diffs");
    },
    getWorkingTreeFingerprint: async (scope: unknown) => {
      scopes.push(scope);
      return {
        version: 1 as const,
        status: "available" as const,
        entries: Array.from({ length: 105 }, (_, i) => ({
          path: `/repo/${i}`,
          repoRelativePath: String(i),
          section: "unstaged" as const,
          fingerprint: (i === 4 ? String(++calls) : "a").padStart(64, "0"),
        })),
      };
    },
  };
  const before = await captureGitWorkingTreeSnapshot(service, "/repo", "remote-fixture");
  const after = await captureGitWorkingTreeSnapshot(service, "/repo", "remote-fixture");
  assert.equal(before?.entries.size, 105);
  assert.deepEqual(changedGitPathsSinceSnapshot(before, after), ["/repo/4"]);
  assert.deepEqual(
    scopes,
    Array(2).fill({ workspacePath: "/repo", workspaceIdentity: "remote-fixture" }),
  );
});

test("unavailable, malformed and changed-version samples cannot select old dirty files", async () => {
  for (const result of [
    { version: 1, status: "unavailable", reason: "changed" },
    { version: 1, status: "available", entries: [{ path: "bad" }] },
  ]) {
    const sample = await captureGitWorkingTreeSnapshot(
      {
        refresh: async () => refreshResult(1),
        getDiff: async () => {
          throw new Error("not a compatibility error");
        },
        getWorkingTreeFingerprint: async () => result as never,
      },
      "/repo",
    );
    assert.equal(sample, null);
  }
  const entry = new Map([["key", { path: "old-dirty", fingerprint: "a" }]]);
  assert.deepEqual(
    changedGitPathsSinceSnapshot(
      { entries: entry, strategy: "legacy" },
      { entries: entry, strategy: "batch-v1" },
    ),
    [],
  );
});

test("legacy capability fallback bounds all diff reads to four concurrent requests", async () => {
  let active = 0,
    peak = 0,
    total = 0;
  const files = Array.from({ length: 105 }, (_, i) => ({
    path: String(i),
    repoRelativePath: String(i),
    section: "unstaged",
    isStaged: false,
  }));
  const sample = await captureGitWorkingTreeSnapshot(
    {
      refresh: async () => ({
        ...refreshResult(),
        unstagedChanges: files as GitRefreshResult["unstagedChanges"],
      }),
      getWorkingTreeFingerprint: async () => {
        throw new Error("proxy method presence is not capability");
      },
      getDiff: async ({ path }: { path: string }) => {
        peak = Math.max(peak, ++active);
        total++;
        await new Promise<void>((resolve) => setImmediate(resolve));
        active--;
        return {
          path,
          availability: "patch" as const,
          patch: path,
          beforeContent: null,
          afterContent: path,
        };
      },
    },
    "/repo",
  );
  assert.equal(sample?.entries.size, 105);
  assert.equal(total, 105);
  assert.equal(peak, 4);
});
