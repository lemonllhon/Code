import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LCODE_PROTOCOL_NAME,
  LCODE_PROTOCOL_VERSION,
  lcodeSessionStateSnapshotSchema,
  appSettingsSchema,
  type LCodeSessionStateSnapshot,
} from "@lcode/shared";
import { writeCodexImportFixture } from "#src/domains/session/testing/sessionImportTestFixture.js";
import { TaskIndexRepo } from "#src/domains/session/task-index/taskIndexRepo.js";
import { getDataBaseDir, setDataBaseDir } from "#src/foundation/paths.js";
import { createLCodeTaskServiceAdapter } from "./lcodeTaskServiceAdapter.js";
import { createLCodeTaskIndexSyncer } from "./lcodeTaskIndexSyncer.js";
import type { ILCodeAgentService } from "./lcodeAgent.js";
import { createSettingService } from "#src/domains/settings/app-settings/settingService.js";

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
  const previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(root, "codex");
  await writeCodexImportFixture(process.env.CODEX_HOME, root, ["chat"]);
  const request = {
    provider: "codex" as const,
    workspacePath: root,
    workspaceIdentity: " fixture-host ",
    sessionIds: ["chat"],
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
      assert.equal(snapshot!.meta.migrationSource, "codex");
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
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    await rm(root, { recursive: true, force: true });
  }
});

test("多目录来源项目保存后，全部会话进入同一目标列表且重载/重复导入仍可恢复", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-migration-project-"));
  const previousBase = getDataBaseDir();
  const previousCodexHome = process.env.CODEX_HOME;
  const previousSettingHome = process.env.LCODE_DESKTOP_HOME_DIR;
  process.env.LCODE_DESKTOP_HOME_DIR = join(root, "destination");
  setDataBaseDir(join(root, "destination"));
  const repo = new TaskIndexRepo(join(root, "destination", "tasks.sqlite"));
  const first = join(root, "front"),
    second = join(root, "back");
  const codexHome = join(root, "codex");
  process.env.CODEX_HOME = codexHome;
  const settingService = createSettingService();
  const snapshots = new Map<string, LCodeSessionStateSnapshot>();
  const calls: CreateParams[] = [];
  const agent = {
    createSession: async (params: CreateParams) => {
      calls.push(params);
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
    settingService,
  });
  try {
    await Promise.all([mkdir(first), mkdir(second)]);
    await writeCodexImportFixture(codexHome, first, ["front-1", "front-2"]);
    await writeCodexImportFixture(codexHome, second, ["back-1"]);
    await writeFile(
      join(codexHome, ".codex-global-state.json"),
      JSON.stringify({
        "local-projects": {
          product: {
            id: "product",
            name: "Imported multi-folder project",
            rootPaths: [first, second],
          },
        },
        "thread-project-assignments": Object.fromEntries(
          ["front-1", "front-2", "back-1"].map((id) => [
            id,
            { projectKind: "local", projectId: "product" },
          ]),
        ),
      }),
    );
    const request = { provider: "codex" as const, sessionIds: ["front-1", "front-2", "back-1"] };
    const result = await service.importSessions(request);
    assert.equal(result.imported.length, 3, JSON.stringify(result));
    assert.ok(
      result.imported.every(
        (item) =>
          item.workspacePath === first && item.project?.name === "Imported multi-folder project",
      ),
    );
    assert.equal((await repo.listTaskMetas({ workspacePath: first })).length, 3);
    assert.equal((await repo.listTaskMetas({ workspacePath: second })).length, 0);
    assert.deepEqual(
      (await createSettingService().get()).projectDefinitions?.projects[0]?.sourceFolderPaths,
      [first, second],
    );
    const repeated = await service.importSessions(request);
    assert.deepEqual(
      repeated.imported.map((item) => item.taskId),
      result.imported.map((item) => item.taskId),
    );
    assert.equal((await createSettingService().get()).projectDefinitions?.projects.length, 1);
    const originalGet = settingService.get;
    const originalMutate = settingService.mutateProject;
    const createCount = calls.length;
    try {
      settingService.get = async () => appSettingsSchema.parse({});
      settingService.mutateProject = async () => ({
        status: "validation_failed",
        project: null,
        reason: "fixture project save failed",
      });
      const rejected = await service.importSessions(request);
      assert.equal(rejected.imported.length, 0);
      assert.equal(rejected.failed.length, 3);
      assert.equal(calls.length, createCount, "项目提交失败不能先创建会话并宣告成功");
    } finally {
      settingService.get = originalGet;
      settingService.mutateProject = originalMutate;
    }
    for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
      const snapshot = await service.getTaskSnapshot({
        taskId: result.imported[2]!.taskId,
        workspacePath: first,
        clientMode,
      });
      assert.deepEqual(
        snapshot?.messages.map((message) => message.content),
        ["question", "answer"],
      );
    }
  } finally {
    (service as typeof service & { disposeAll(): void }).disposeAll();
    setDataBaseDir(previousBase);
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    if (previousSettingHome === undefined) delete process.env.LCODE_DESKTOP_HOME_DIR;
    else process.env.LCODE_DESKTOP_HOME_DIR = previousSettingHome;
    await rm(root, { recursive: true, force: true });
  }
});
