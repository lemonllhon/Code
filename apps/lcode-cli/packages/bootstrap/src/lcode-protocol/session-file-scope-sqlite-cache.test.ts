import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSqliteSessionStore } from "@lcode/adapters/storage";
import {
  RewindScope,
  SESSION_ENTRY_WORKSPACE_CHECKPOINT,
  createProjectId,
  createSessionId,
  type WorkspaceId,
} from "@lcode/contracts";
import { lcodeSessionSubagentsResultSchema } from "@lcode/shared";
import { childHistoryFixture } from "./child-history-readonly.fixture.js";
import { listSessionSubagents } from "./server-operations.js";
import { resetSessionFileScopeCachesForTest } from "./session-file-scope-cache.js";

test("session.file_scope_paths persists resolved checkpoint paths in SQLite and skips failed reads", async (t) => {
  resetSessionFileScopeCachesForTest();
  const dir = mkdtempSync(join(tmpdir(), "lcode-file-scope-sqlite-"));
  const store = createSqliteSessionStore({ dbPath: join(dir, "sessions.db") });
  t.after(() => {
    resetSessionFileScopeCachesForTest();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const sessionId = createSessionId();
  await store.createSession({
    id: sessionId,
    projectID: createProjectId(),
    slug: "sqlite-cache-test",
    directory: dir,
    workspaceID: "ws-sqlite-cache" as WorkspaceId,
    title: "SQLite Cache Test",
    version: "1",
  });
  await store.saveSessionEntry({
    id: "workspace-checkpoint:cp-sql-1",
    sessionID: sessionId,
    type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
    time: { created: 1_010, updated: 1_010 },
    data: {
      eventId: "cp-sql-1",
      sequenceNumber: 1,
      traceId: "trace-sql-1",
      payload: {
        checkpointId: "cp-sql-1",
        scope: RewindScope.Workspace,
        messageId: "m1",
        targetMessageId: "m1",
        snapshotRef: "ref://sql-ok-1",
      },
    },
  });
  await store.saveSessionEntry({
    id: "workspace-checkpoint:cp-sql-2",
    sessionID: sessionId,
    type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
    time: { created: 1_020, updated: 1_020 },
    data: {
      eventId: "cp-sql-2",
      sequenceNumber: 2,
      traceId: "trace-sql-1",
      payload: {
        checkpointId: "cp-sql-2",
        scope: RewindScope.Workspace,
        messageId: "m2",
        targetMessageId: "m2",
        snapshotRef: "ref://sql-flaky-2",
      },
    },
  });

  const f = childHistoryFixture();
  f.context.deps.sessionStore = store;
  let failSecondArtifact = true;
  const readRefs: string[] = [];
  f.context.deps.readWorkspaceCheckpointArtifact = async (uri) => {
    readRefs.push(uri);
    if (uri === "ref://sql-ok-1") {
      return JSON.stringify({ files: [{ path: "src/a.ts" }, { path: "src/b.ts" }] });
    }
    if (failSecondArtifact) {
      throw new Error("transient disk read error");
    }
    return JSON.stringify({ files: [{ path: "src/c.ts" }] });
  };

  // 首次冷读：ref://sql-ok-1 成功并持久化到 SQLite；ref://sql-flaky-2 失败，不得落库也不得写入水位缓存。
  const first = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
  );
  assert.deepEqual(first.fileScopePaths, ["src/a.ts", "src/b.ts"]);
  assert.deepEqual([...readRefs].sort(), ["ref://sql-flaky-2", "ref://sql-ok-1"]);

  // 模拟 CLI 进程重启（清空全部进程内 LRU 缓存），且第二个 artifact 恢复可读。
  resetSessionFileScopeCachesForTest();
  failSecondArtifact = false;
  readRefs.length = 0;

  // 二次冷读：ref://sql-ok-1 直接命中 SQLite（不再读磁盘），仅补读上次失败的 ref://sql-flaky-2 并落库。
  const second = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
  );
  assert.deepEqual(second.fileScopePaths, ["src/a.ts", "src/b.ts", "src/c.ts"]);
  assert.deepEqual(readRefs, ["ref://sql-flaky-2"]);

  // 再次模拟 CLI 进程重启：全部检查点均命中 SQLite，零磁盘 artifact 读取。
  resetSessionFileScopeCachesForTest();
  readRefs.length = 0;
  const third = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
  );
  assert.deepEqual(third.fileScopePaths, ["src/a.ts", "src/b.ts", "src/c.ts"]);
  assert.deepEqual(readRefs, []);
});
