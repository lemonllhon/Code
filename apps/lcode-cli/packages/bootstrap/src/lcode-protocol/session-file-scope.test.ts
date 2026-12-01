import assert from "node:assert/strict";
import test from "node:test";
import {
  RewindScope,
  SESSION_ENTRY_WORKSPACE_CHECKPOINT,
  SESSION_ENTRY_WORKSPACE_FILE_REWIND,
  type MessageId,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionId,
  type SessionInfo,
} from "@lcode/contracts";
import { collectSessionFileScope } from "./session-file-scope.js";
import { listSessionSubagents } from "./server-operations.js";
import {
  lcodeSessionSubagentsParamsSchema,
  lcodeSessionSubagentsResultSchema,
} from "@lcode/shared";
import { childHistoryFixture } from "./child-history-readonly.fixture.js";

test("Host file scope follows real persisted descendants without consulting stale actor IDs", async () => {
  const root = { id: "root", workspaceID: "one", taskType: "interactive" } as SessionInfo;
  const rows = [
    root,
    { id: "actor", parentID: "root", workspaceID: "one", taskType: "workflow_child" },
    { id: "nested", parentID: "actor", workspaceID: "one", taskType: "nested_workflow_child" },
    { id: "agent", parentID: "nested", workspaceID: "one", taskType: "subagent_child" },
    { id: "legacy", parentID: "agent", taskType: "subagent_child" },
    { id: "side", parentID: "root", workspaceID: "one", taskType: "selection_side_chat" },
    { id: "other", parentID: "root", workspaceID: "two", taskType: "workflow_child" },
    { id: "unrelated", parentID: "elsewhere", workspaceID: "one", taskType: "workflow_child" },
  ] as SessionInfo[];
  const calls: string[] = [];
  const scope = await collectSessionFileScope(
    {
      listSessions: async (input) => {
        assert.equal(input?.includeArchived, true);
        calls.push(input!.parentID!);
        return rows; // deliberately broad adapter: owner still validates every row
      },
    },
    root,
    async (session) => session.workspaceID ?? "one",
  );
  assert.deepEqual(scope, ["root", "actor", "nested", "agent", "legacy"]);
  assert.deepEqual(calls, scope);
});

test("directory I/O failures never become a successful partial scope", async () => {
  const cause = new Error("fixture storage failure");
  await assert.rejects(
    collectSessionFileScope(
      {
        listSessions: async () => {
          throw cause;
        },
      },
      { id: "root" } as SessionInfo,
      async () => "one",
    ),
    (error) => error === cause,
  );
});

test("authoritative file scope is opt-in on the existing strict Host query without activating a runtime", async () => {
  const f = childHistoryFixture();
  let queries = 0;
  f.store.listSessions = async () => {
    queries++;
    return [];
  };
  const ordinary = await listSessionSubagents(f.context, { sessionId: f.sessionId });
  assert.equal(ordinary.fileScopeSessionIds, undefined);
  assert.equal(queries, 0);
  const result = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, { sessionId: f.sessionId, includeFileScope: true }),
  );
  assert.deepEqual(result.fileScopeSessionIds, [f.sessionId]);
  assert.equal(queries, 1);
  assert.equal(f.appCreations(), 0);
  assert.equal(
    lcodeSessionSubagentsParamsSchema.safeParse({
      sessionId: f.sessionId,
      includeFileScope: "true",
    }).success,
    false,
  );
});

test("fileScopeOnly skips loading parent and child messages while preserving authoritative fileScopeSessionIds", async () => {
  const f = childHistoryFixture();
  let messageReads = 0;
  f.store.messages = async () => {
    messageReads++;
    return [];
  };
  f.store.listSessions = async (input) =>
    input?.parentID === f.sessionId
      ? [
          {
            id: "child-1",
            parentID: f.sessionId,
            taskType: "subagent_child",
            workspaceID: f.stored.workspaceID,
          } as SessionInfo,
        ]
      : [];
  const result = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId: f.sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
    }),
  );
  assert.deepEqual(result.fileScopeSessionIds, [f.sessionId, "child-1"]);
  assert.deepEqual(result.childSessionIds, ["child-1"]);
  assert.equal(messageReads, 0, "fileScopeOnly must not deserialize session messages/parts");
  assert.equal(result.fileScopePaths, undefined);
  assert.equal(f.appCreations(), 0);
});

test("fileScopeOnly + includeFilePaths collects active non-reverted checkpoint paths in one RPC and caches immutable refs", async () => {
  const f = childHistoryFixture();
  const childId = "child-scope-paths";
  let messageReads = 0;
  const artifactReads: string[] = [];

  f.store.messages = async () => {
    messageReads += 1;
    return [];
  };
  f.store.listSessions = async (input) =>
    input?.parentID === f.sessionId
      ? [
          {
            id: childId,
            parentID: f.sessionId,
            taskType: "subagent_child",
            workspaceID: f.stored.workspaceID,
            directory: f.stored.directory,
          } as SessionInfo,
        ]
      : [];
  const baseGetSession = f.store.getSession.bind(f.store);
  f.store.getSession = async (id) => {
    if (String(id) === childId) {
      return {
        id: childId as SessionId,
        parentID: f.sessionId as SessionId,
        taskType: "subagent_child",
        workspaceID: f.stored.workspaceID,
        directory: f.stored.directory,
        time: { created: 1, updated: 2 },
      } as SessionInfo;
    }
    return baseGetSession(id);
  };

  const checkpointEntry = (
    sid: string,
    id: string,
    msgId: string,
    snapshotRef: string,
    seq: number,
  ): SessionEntryInfo => ({
    id: `workspace-checkpoint:${id}`,
    sessionID: sid as SessionId,
    type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
    time: { created: seq * 10, updated: seq * 10 },
    data: {
      eventId: id,
      sequenceNumber: seq,
      traceId: "trace-1",
      payload: {
        checkpointId: id,
        scope: RewindScope.Workspace,
        messageId: msgId,
        targetMessageId: msgId,
        snapshotRef,
      },
    },
  });

  const entriesBySession = new Map<string, SessionEntryInfo[]>([
    [
      f.sessionId,
      [
        checkpointEntry(f.sessionId, "cp-active", "m1", "ref://unique-active-1", 1),
        checkpointEntry(f.sessionId, "cp-reverted", "m2", "ref://unique-reverted-2", 2),
        checkpointEntry(f.sessionId, "cp-corrupt", "m3", "ref://unique-corrupt-3", 3),
        {
          id: "workspace-file-rewind:rw-1",
          sessionID: f.sessionId as SessionId,
          type: SESSION_ENTRY_WORKSPACE_FILE_REWIND,
          time: { created: 40, updated: 40 },
          data: {
            eventId: "rw-1",
            sequenceNumber: 4,
            traceId: "trace-1",
            payload: {
              rewindId: "rw-1",
              scope: RewindScope.Workspace,
              strategy: "active_chain",
              targetMessageId: "m2",
              targetCheckpointId: "cp-reverted",
              reason: "file_summary_rewind",
            },
          },
        },
      ],
    ],
    [childId, [checkpointEntry(childId, "cp-child", "cm1", "ref://unique-child-4", 1)]],
  ]);

  f.store.sessionEntries = async ({ sessionID, type }) =>
    (entriesBySession.get(String(sessionID)) ?? []).filter((entry) => !type || entry.type === type);

  f.context.deps.readWorkspaceCheckpointArtifact = async (uri) => {
    artifactReads.push(uri);
    if (uri === "ref://unique-active-1") {
      return JSON.stringify({ files: [{ path: "src/a.ts" }, { path: "src/b.ts" }] });
    }
    if (uri === "ref://unique-child-4") {
      return JSON.stringify({ files: [{ path: "src/c.ts" }, { path: "src/a.ts" }] });
    }
    throw new Error("corrupt artifact");
  };

  const first = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId: f.sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
  );
  assert.deepEqual(first.fileScopePaths, ["src/a.ts", "src/b.ts", "src/c.ts"]);
  assert.equal(messageReads, 0, "sessions without conversation revert must not load messages");
  assert.equal(
    artifactReads.includes("ref://unique-reverted-2"),
    false,
    "reverted checkpoint artifacts must not be read",
  );
  assert.equal(f.appCreations(), 0);

  // 第二次调用应直接命中不可变 snapshotRef 缓存（有效 ref 不再重复读盘，仅失败 ref 会重试）。
  artifactReads.length = 0;
  const second = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId: f.sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
  );
  assert.deepEqual(second.fileScopePaths, ["src/a.ts", "src/b.ts", "src/c.ts"]);
  assert.deepEqual(artifactReads, ["ref://unique-corrupt-3"]);
});

test("fileScopeOnly + includeFilePaths excludes checkpoints pruned by conversation revert", async () => {
  const f = childHistoryFixture();
  (f.stored as SessionInfo).revert = {
    messageID: "m2" as MessageId,
    targetMessageID: "m2" as MessageId,
    branchCutAfterMessageID: "m2" as MessageId,
  };
  f.store.listSessions = async () => [];
  f.store.messages = async () =>
    [
      { info: { id: "m1" as MessageId }, parts: [] },
      { info: { id: "m2" as MessageId }, parts: [] },
      { info: { id: "m3" as MessageId }, parts: [] },
    ] as unknown as MessageWithParts[];
  f.store.sessionEntries = async ({ type }) =>
    type === SESSION_ENTRY_WORKSPACE_CHECKPOINT
      ? [
          {
            id: "workspace-checkpoint:cp-kept",
            sessionID: f.sessionId as SessionId,
            type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
            time: { created: 10, updated: 10 },
            data: {
              eventId: "cp-kept",
              sequenceNumber: 1,
              traceId: "trace-1",
              payload: {
                checkpointId: "cp-kept",
                scope: RewindScope.Workspace,
                messageId: "m1",
                targetMessageId: "m1",
                snapshotRef: "ref://branch-kept-1",
              },
            },
          },
          {
            id: "workspace-checkpoint:cp-pruned",
            sessionID: f.sessionId as SessionId,
            type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
            time: { created: 20, updated: 20 },
            data: {
              eventId: "cp-pruned",
              sequenceNumber: 2,
              traceId: "trace-1",
              payload: {
                checkpointId: "cp-pruned",
                scope: RewindScope.Workspace,
                messageId: "m2",
                targetMessageId: "m2",
                snapshotRef: "ref://branch-pruned-2",
              },
            },
          },
          {
            id: "workspace-checkpoint:cp-new-branch",
            sessionID: f.sessionId as SessionId,
            type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
            time: { created: 30, updated: 30 },
            data: {
              eventId: "cp-new-branch",
              sequenceNumber: 3,
              traceId: "trace-1",
              payload: {
                checkpointId: "cp-new-branch",
                scope: RewindScope.Workspace,
                messageId: "m3",
                targetMessageId: "m3",
                snapshotRef: "ref://branch-new-3",
              },
            },
          },
        ]
      : [];
  f.context.deps.readWorkspaceCheckpointArtifact = async (uri) => {
    if (uri === "ref://branch-kept-1") return JSON.stringify({ files: [{ path: "kept.ts" }] });
    if (uri === "ref://branch-pruned-2") return JSON.stringify({ files: [{ path: "pruned.ts" }] });
    return JSON.stringify({ files: [{ path: "new-branch.ts" }] });
  };

  const result = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId: f.sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
  );
  assert.deepEqual(result.fileScopePaths, ["kept.ts", "new-branch.ts"]);
});

test("session/subagents fileScopePaths uses lightweight messageInfos for revert and caches by strict watermark", async () => {
  const f = childHistoryFixture();
  const parent = f.stored as SessionInfo;
  parent.time.updated = 1000;
  parent.revert = {
    messageID: "m2" as MessageId,
    targetMessageID: "m2" as MessageId,
    branchCutAfterMessageID: "m2" as MessageId,
    keptMessageIDs: ["m1" as MessageId],
    branchGeneration: 1,
  };
  f.store.listSessions = async () => [];
  let fullMessagesCalls = 0;
  let messageInfosCalls = 0;
  f.store.messages = async () => {
    fullMessagesCalls += 1;
    throw new Error("should not decode full parts when messageInfos is available");
  };
  f.store.messageInfos = async () => {
    messageInfosCalls += 1;
    return [
      { id: "m1" as MessageId, sessionID: f.sessionId as SessionId, role: "assistant" },
      { id: "m2" as MessageId, sessionID: f.sessionId as SessionId, role: "assistant" },
      { id: "m3" as MessageId, sessionID: f.sessionId as SessionId, role: "assistant" },
    ] as unknown as Awaited<ReturnType<NonNullable<typeof f.store.messageInfos>>>;
  };
  const checkpoints = [
    {
      id: "workspace-checkpoint:cp-wm-1",
      sessionID: f.sessionId as SessionId,
      type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
      time: { created: 10, updated: 10 },
      data: {
        eventId: "cp-wm-1",
        sequenceNumber: 1,
        traceId: "trace-1",
        payload: {
          checkpointId: "cp-wm-1",
          scope: RewindScope.Workspace,
          messageId: "m1",
          targetMessageId: "m1",
          snapshotRef: "ref://wm-kept-1",
        },
      },
    },
    {
      id: "workspace-checkpoint:cp-wm-2",
      sessionID: f.sessionId as SessionId,
      type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
      time: { created: 20, updated: 20 },
      data: {
        eventId: "cp-wm-2",
        sequenceNumber: 2,
        traceId: "trace-1",
        payload: {
          checkpointId: "cp-wm-2",
          scope: RewindScope.Workspace,
          messageId: "m2",
          targetMessageId: "m2",
          snapshotRef: "ref://wm-pruned-2",
        },
      },
    },
  ];
  f.store.sessionEntries = async ({ type }) =>
    type === SESSION_ENTRY_WORKSPACE_CHECKPOINT ? [...checkpoints] : [];
  let artifactReads = 0;
  f.context.deps.readWorkspaceCheckpointArtifact = async (uri) => {
    artifactReads += 1;
    if (uri === "ref://wm-kept-1") return JSON.stringify({ files: [{ path: "kept.ts" }] });
    if (uri === "ref://wm-added-3") return JSON.stringify({ files: [{ path: "added.ts" }] });
    return JSON.stringify({ files: [{ path: "pruned.ts" }] });
  };

  const first = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId: f.sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
  );
  assert.deepEqual(first.fileScopePaths, ["kept.ts"]);
  assert.equal(fullMessagesCalls, 0);
  assert.equal(messageInfosCalls, 1);
  assert.equal(artifactReads, 1);

  // 同水位二次请求直接命中严格水位缓存，不再重扫 messageInfos 或 artifact。
  const second = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId: f.sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
  );
  assert.deepEqual(second.fileScopePaths, ["kept.ts"]);
  assert.equal(messageInfosCalls, 1);
  assert.equal(artifactReads, 1);

  // 新增 checkpoint 并推进会话更新时间后缓存立即失效并读取新路径。
  parent.time.updated = 2000;
  checkpoints.push({
    id: "workspace-checkpoint:cp-wm-3",
    sessionID: f.sessionId as SessionId,
    type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
    time: { created: 30, updated: 30 },
    data: {
      eventId: "cp-wm-3",
      sequenceNumber: 3,
      traceId: "trace-1",
      payload: {
        checkpointId: "cp-wm-3",
        scope: RewindScope.Workspace,
        messageId: "m3",
        targetMessageId: "m3",
        snapshotRef: "ref://wm-added-3",
      },
    },
  });
  const third = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId: f.sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
      includeFilePaths: true,
    }),
  );
  assert.deepEqual(third.fileScopePaths, ["added.ts", "kept.ts"]);
  assert.equal(fullMessagesCalls, 0);
  assert.equal(messageInfosCalls, 2);
});
