import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LCODE_PROTOCOL_NAME,
  LCODE_PROTOCOL_VERSION,
  lcodeSessionStateSnapshotSchema,
  type LCodeSessionStateSnapshot,
} from "@lcode/shared";
import { TaskIndexRepo } from "../session/taskIndexRepo.js";
import { getDataBaseDir, setDataBaseDir } from "../paths.js";
import { createLCodeTaskServiceAdapter } from "./lcodeTaskServiceAdapter.js";
import { createLCodeTaskIndexSyncer } from "./lcodeTaskIndexSyncer.js";
import type { ILCodeAgentService } from "./lcodeAgent.js";

type CreateParams = Parameters<ILCodeAgentService["createSession"]>[0];
function importedSnapshot(params: CreateParams): LCodeSessionStateSnapshot {
  const history = params.importedHistory!;
  assert.notEqual(history.source, "sharedContext");
  if (history.source === "sharedContext") throw new Error("unexpected shared context");
  const sessionId = params.sessionId!;
  return lcodeSessionStateSnapshotSchema.parse({
    protocol: { name: LCODE_PROTOCOL_NAME, version: LCODE_PROTOCOL_VERSION },
    session: {
      sessionId,
      workspace: {
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
        workspaceKey: params.workspaceIdentity || params.workspacePath,
      },
      sessionKind: "interactive",
      title: history.title,
      mode: "build",
      status: "idle",
      createdAt: history.createdAt,
      updatedAt: history.updatedAt,
    },
    settings: {
      model: { available: [] },
      thoughtLevel: { enabled: false, available: [] },
      mode: { current: "build" },
    },
    projection: {
      sessionId,
      status: "idle",
      mode: "build",
      turnCount: 1,
      totalTokenCount: 0,
      contextUsed: 0,
      contextWindow: 200000,
      pendingPermissions: [],
      activeToolCalls: [],
      backgroundJobs: [],
    },
    runtime: { eventSeq: 0, stateRevision: 0, pendingRequestIds: [] },
    messages: history.messages.map((message, index) => {
      const messageId = `${sessionId}-${index}`;
      return {
        info: {
          messageId,
          sessionId,
          role: message.role,
          time: { created: message.timestamp },
          agent: "build",
          ...(message.role === "user"
            ? { metadata: { migrationSource: history.source } }
            : {
                parentMessageId: `${sessionId}-0`,
                path: { cwd: params.workspacePath, root: params.workspacePath },
                cost: 0,
                tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                finish: "stop",
              }),
        },
        parts: [
          {
            partId: `${messageId}-text`,
            messageId,
            sessionId,
            type: "text",
            text: message.content,
          },
        ],
      };
    }),
    slashCommands: [],
  });
}

test("migration serializes createSession and desktop/mobile recover the same indexed history", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-migration-host-"));
  const previousBase = getDataBaseDir();
  setDataBaseDir(root);
  const repo = new TaskIndexRepo(join(root, "tasks.sqlite"));
  const calls: CreateParams[] = [];
  const snapshots = new Map<string, LCodeSessionStateSnapshot>();
  let release!: () => void;
  let started!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const firstGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const agent = {
    createSession: async (params: CreateParams) => {
      calls.push(params);
      if (calls.length === 1) {
        started();
        await firstGate;
      }
      const snapshot = importedSnapshot(params);
      snapshots.set(params.sessionId!, snapshot);
      return snapshot;
    },
    resumeSession: async ({ sessionId }: { sessionId: string }) => snapshots.get(sessionId)!,
    onAgentRuntimeLifecycle: () => ({ dispose() {} }),
    getWorkspaceRuntimeIdentity: () => null,
    disposeAll() {},
  } as unknown as ILCodeAgentService;
  const syncer = createLCodeTaskIndexSyncer({ agentService: agent, taskIndexRepo: repo });
  const service = createLCodeTaskServiceAdapter({
    lcodeAgentService: agent,
    taskIndexRepo: repo,
    taskIndexSyncer: syncer,
  });
  const request = {
    provider: "chatgpt" as const,
    workspacePath: root,
    workspaceIdentity: " fixture-host ",
    sessionIds: ["chat"],
    chatgptJson: JSON.stringify([
      {
        id: "chat",
        title: "Imported history",
        create_time: 1_759_276_800,
        update_time: 1_759_276_900,
        current_node: "a",
        mapping: {
          u: {
            parent: null,
            message: {
              author: { role: "user" },
              create_time: 1_759_276_800,
              content: { content_type: "text", parts: ["question"] },
            },
          },
          a: {
            parent: "u",
            message: {
              author: { role: "assistant" },
              create_time: 1_759_276_900,
              content: { content_type: "text", parts: ["answer"] },
            },
          },
        },
      },
    ]),
  };
  try {
    const first = service.importSessions(request);
    await firstStarted;
    const second = service.importSessions(request);
    await Promise.resolve();
    assert.equal(calls.length, 1, "second request must wait for the import owner");
    release();
    const results = await Promise.all([first, second]);
    assert.ok(
      results.every((result) => result.imported.length === 1),
      JSON.stringify(results),
    );
    assert.equal(calls[0]!.sessionId, calls[1]!.sessionId);
    assert.equal(calls[0]!.workspaceIdentity, "fixture-host");
    assert.equal(calls[0]!.model, undefined);
    assert.equal(calls[0]!.persistence, "immediate");
    for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
      const snapshot = await service.getTaskSnapshot({
        taskId: calls[0]!.sessionId!,
        workspacePath: root,
        workspaceIdentity: "fixture-host",
        clientMode,
      });
      assert.deepEqual(
        snapshot!.messages.map((message) => message.content),
        ["question", "answer"],
      );
      assert.equal(snapshot!.meta.migrationSource, "chatgpt");
      assert.equal(snapshot!.meta.updatedAt, 1_759_276_900_000);
    }
    assert.equal(
      (await repo.listTaskMetas({ workspacePath: root, workspaceIdentity: "fixture-host" })).length,
      1,
    );
  } finally {
    release();
    (service as typeof service & { disposeAll(): void }).disposeAll();
    setDataBaseDir(previousBase);
    await rm(root, { recursive: true, force: true });
  }
});
