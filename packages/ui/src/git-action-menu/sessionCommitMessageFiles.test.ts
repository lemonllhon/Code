import assert from "node:assert/strict";
import test from "node:test";
import type {
  ConversationRow,
  V4ConversationFileChangesResult,
} from "@lcode/shared/lcode-protocol-v4";
import {
  buildSessionCommitFileScopeCacheKey,
  collectSessionCommitFilePaths,
  readCachedSessionCommitFileScope,
  writeCachedSessionCommitFileScope,
  type SessionCommitFileReader,
} from "./sessionCommitMessageFiles.js";
import { canGenerateSessionCommitSummary } from "./autoCommitMessage.js";

function header(rowId: number, reverted = false): ConversationRow {
  return {
    kind: "turnHeader",
    rowId,
    entityId: `turn-${rowId}`,
    turnId: `turn-${rowId}`,
    createdAt: 1,
    createdAtSeq: 1,
    origin: "userInput",
    state: "completedSuccess",
    startedAt: 1,
    fileChanges: { files: 1, additions: 1, deletions: 0, state: reverted ? "reverted" : "active" },
  } as ConversationRow;
}
function changes(path: string, reverted = false): V4ConversationFileChangesResult {
  return {
    files: 1,
    additions: 1,
    deletions: 0,
    state: reverted ? "reverted" : "active",
    items: [{ path, additions: 1, deletions: 0, writeCount: 1, toolNames: ["Edit"], patches: [] }],
  };
}

test("父会话、工作流子会话与分页历史均按各自 revision 读取；不读取其它会话", async () => {
  const queried: string[] = [];
  const reader: SessionCommitFileReader = {
    async rowsRange({ sessionId, beforeRowId }) {
      queried.push(sessionId);
      return {
        rows: sessionId === "root" ? [header(beforeRowId ? 1 : 10)] : [header(20)],
        atRevision: sessionId === "root" ? 11 : 22,
        atLogEpoch: sessionId,
        atSeq: 1,
        hasMore: sessionId === "root" && !beforeRowId,
      };
    },
    async fileChanges({ sessionId, target, baseRevision, baseLogEpoch }) {
      assert.equal(baseRevision, sessionId === "root" ? 11 : 22);
      assert.equal(baseLogEpoch, sessionId);
      return changes(sessionId === "root" ? `root-${target.rowId}.ts` : "workflow.ts");
    },
  };
  assert.deepEqual(
    await collectSessionCommitFilePaths(reader, ["root", "actor", "actor"], () => true),
    ["root-1.ts", "root-10.ts", "workflow.ts"],
  );
  assert.deepEqual(queried.sort(), ["actor", "root", "root"]);
});

test("不把回滚轮次、无修改轮次或已回滚文件详情作为证据", async () => {
  let count = 0;
  const reader: SessionCommitFileReader = {
    async rowsRange() {
      return {
        rows: [header(1, true), { ...header(2), fileChanges: undefined }, header(3)],
        atRevision: 1,
        atLogEpoch: "epoch",
        atSeq: 1,
        hasMore: false,
      };
    },
    async fileChanges() {
      count++;
      return changes("reverted.ts", true);
    },
  };
  assert.deepEqual(await collectSessionCommitFilePaths(reader, ["root"], () => true), []);
  assert.equal(count, 1);
});

test("分页期间换代或游标不前进时拒绝混合范围", async () => {
  let count = 0;
  const reader: SessionCommitFileReader = {
    async rowsRange() {
      return {
        rows: [header(10)],
        atRevision: 1,
        atLogEpoch: `epoch-${++count}`,
        atSeq: 1,
        hasMore: true,
      };
    },
    async fileChanges() {
      return changes("a.ts");
    },
  };
  await assert.rejects(
    collectSessionCommitFilePaths(reader, ["root"], () => true),
    /scope_changed/,
  );
  reader.rowsRange = async () => ({
    rows: [header(10)],
    atRevision: 1,
    atLogEpoch: "epoch",
    atSeq: 1,
    hasMore: true,
  });
  await assert.rejects(
    collectSessionCommitFilePaths(reader, ["root"], () => true),
    /cursor_invalid/,
  );
});

test("切换会话后迟到的详情不能发布文件范围", async () => {
  let alive = true;
  const reader: SessionCommitFileReader = {
    async rowsRange() {
      return { rows: [header(1)], atRevision: 1, atLogEpoch: "epoch", atSeq: 1, hasMore: false };
    },
    async fileChanges() {
      alive = false;
      return changes("a.ts");
    },
  };
  assert.deepEqual(await collectSessionCommitFilePaths(reader, ["root"], () => alive), []);
});

test("终态轮次文件路径缓存命中后不重复请求 fileChanges，换代或回滚后正确失效", async () => {
  let fileChangesCalls = 0;
  let epoch = "epoch-1";
  let reverted = false;
  const cache = new Map<string, readonly string[]>();
  const reader: SessionCommitFileReader = {
    async rowsRange() {
      return {
        rows: [header(1, reverted), header(2, false)],
        atRevision: 5,
        atLogEpoch: epoch,
        atSeq: 1,
        hasMore: false,
      };
    },
    async fileChanges({ target }) {
      fileChangesCalls++;
      return changes(`file-${target.rowId}.ts`);
    },
  };
  assert.deepEqual(await collectSessionCommitFilePaths(reader, ["root"], () => true, cache), [
    "file-1.ts",
    "file-2.ts",
  ]);
  assert.equal(fileChangesCalls, 2);

  // 同一 logEpoch / state 重复收集：全部命中终态缓存，0 次 fileChanges RPC
  assert.deepEqual(await collectSessionCommitFilePaths(reader, ["root"], () => true, cache), [
    "file-1.ts",
    "file-2.ts",
  ]);
  assert.equal(fileChangesCalls, 2);

  // 第 1 轮回滚后：只保留第 2 轮（仍命中缓存），不误用已回滚路径
  reverted = true;
  assert.deepEqual(await collectSessionCommitFilePaths(reader, ["root"], () => true, cache), [
    "file-2.ts",
  ]);
  assert.equal(fileChangesCalls, 2);

  // logEpoch 换代后：缓存键隔离，重新查询有效轮次
  epoch = "epoch-2";
  assert.deepEqual(await collectSessionCommitFilePaths(reader, ["root"], () => true, cache), [
    "file-2.ts",
  ]);
  assert.equal(fileChangesCalls, 3);
});

test("手动入口仍受自动提交设置、终态、仓库与会话权限控制", () => {
  const input = {
    enabled: true,
    sessionId: "root",
    readOnly: false,
    sideChat: false,
    phase: "completedSuccess" as const,
    repositoryAvailable: true,
    repositoryDirty: true,
  };
  assert.equal(canGenerateSessionCommitSummary(input), true);
  for (const patch of [
    { enabled: false },
    { sessionId: null },
    { readOnly: true },
    { sideChat: true },
    { phase: "running" as const },
    { repositoryAvailable: false },
    { repositoryDirty: false },
  ]) {
    assert.equal(canGenerateSessionCommitSummary({ ...input, ...patch }), false);
  }
});

test("会话级文件范围缓存按权威作用域与历史水位命中并在超限时按 LRU 淘汰", () => {
  const cache = new Map<string, readonly string[]>();
  const baseInput = {
    scopeKey: '["ws-a","epoch-1"]',
    sessionId: "sess-long",
    originWorkspaceKey: "ws-a",
    remoteSessionId: null,
    refreshKey: '["epoch-1","completedSuccess",0,[],3,0]',
    candidatePathsKey: "[]",
  };
  const keyA = buildSessionCommitFileScopeCacheKey(baseInput);
  const keyB = buildSessionCommitFileScopeCacheKey({ ...baseInput, sessionId: "sess-b" });
  const keyC = buildSessionCommitFileScopeCacheKey({ ...baseInput, sessionId: "sess-c" });
  const keyNextRevision = buildSessionCommitFileScopeCacheKey({
    ...baseInput,
    refreshKey: '["epoch-1","completedSuccess",0,[],4,0]',
  });
  const keyNextEpoch = buildSessionCommitFileScopeCacheKey({
    ...baseInput,
    scopeKey: '["ws-a","epoch-2"]',
  });

  writeCachedSessionCommitFileScope(cache, keyA, ["a.ts", "b.ts"], 2);
  writeCachedSessionCommitFileScope(cache, keyB, ["c.ts"], 2);
  // 访问 keyA 刷新其 LRU 顺序，随后写入 keyC 应淘汰最久未用的 keyB。
  assert.deepEqual(readCachedSessionCommitFileScope(cache, keyA), ["a.ts", "b.ts"]);
  writeCachedSessionCommitFileScope(cache, keyC, ["d.ts"], 2);

  assert.deepEqual(readCachedSessionCommitFileScope(cache, keyA), ["a.ts", "b.ts"]);
  assert.equal(readCachedSessionCommitFileScope(cache, keyB), undefined);
  assert.deepEqual(readCachedSessionCommitFileScope(cache, keyC), ["d.ts"]);
  assert.equal(readCachedSessionCommitFileScope(cache, keyNextRevision), undefined);
  assert.equal(readCachedSessionCommitFileScope(cache, keyNextEpoch), undefined);
});
