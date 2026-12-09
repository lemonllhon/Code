import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createRootTraceContext,
  createSessionId,
  MEMORY_HISTORY_TOOL_NAME,
  MEMORY_REVIEW_TOOL_NAME,
  MEMORY_SEARCH_TOOL_NAME,
  RESPOND_TO_COORDINATOR_TOOL_NAME,
  type CreateSessionInput,
  type FileSystemPort,
  type Model,
  type SessionStorePort,
} from "@lcode/contracts";
import { AgentRuntime } from "../agent-runtime.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { refreshBranchAwareBuiltInTools } from "./embedded-search-branch.js";
import { respondToCoordinatorToolEntry } from "../../tool/handlers/respond-to-coordinator.js";

function createTestStore(): SessionStorePort {
  return {
    createSession: async (input: CreateSessionInput) => ({
      ...input,
      time: { created: 1, updated: 1 },
    }),
    getSession: async () => null,
    getProjectPermission: async () => null,
    saveSessionEntry: async (entry) => entry,
    updateSession: async () => ({}),
  } as unknown as SessionStorePort;
}

const dummyModel = {
  providerId: "fixture",
  modelId: "fixture",
  options: {},
  properties: {
    contextWindow: 200_000,
    supportsNativeWebSearch: false,
    inputFormat: {
      supportsImages: false,
      supportsAudio: false,
      supportsVideo: false,
      supportsPdf: false,
    },
  },
} as unknown as Model;

test("foreground subagents omit RespondToCoordinator and hide Memory tools when Project Memory is unavailable", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-subagent-caps-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const parentId = createSessionId("caps-parent-no-mem");
  let sequence = 0;
  const parent = new AgentRuntime(
    parentId,
    {
      workingDirectory: root,
      workspacePath: root,
      mode: "yolo",
      modelSelection: { providerId: "fixture", modelId: "fixture" },
      memory: { enabled: false },
      subagents: { outputRootDir: root },
      mcp: { enabled: false },
    },
    {
      sessionStore: createTestStore(),
      eventStore: {
        append: async (event: object) => ({ ...event, sequenceNumber: ++sequence }),
        load: async () => [],
      } as never,
      modelFactory: () => dummyModel,
      resolveGitContext: async () => ({ status: "available", partial: false, repositories: [] }),
      resolveGitAccount: async () => ({ status: "error", error: "git-account-scope-unavailable" }),
    },
  );

  let childToolNames: string[] = [];
  let childToolNamesAfterRefresh: string[] = [];
  const originalExecuteTurn = AgentRuntime.prototype.executeTurn;
  AgentRuntime.prototype.executeTurn = async function () {
    const child = this as unknown as AgentRuntimeInternal;
    childToolNames = child.getTools(dummyModel).map((tool) => tool.name);
    refreshBranchAwareBuiltInTools(child);
    childToolNamesAfterRefresh = child.getTools(dummyModel).map((tool) => tool.name);
    return { response: "ok", events: [], traceId: child.rootTraceContext.traceId } as never;
  };

  try {
    const result = await (parent as unknown as AgentRuntimeInternal).subagentPort!.run({
      sessionId: parentId,
      agentType: "general-purpose",
      description: "foreground capabilities",
      prompt: "inspect tools",
      parentToolCallId: "tc-fg",
      workingDirectory: root,
      workspaceRoot: root,
      trace: createRootTraceContext({ sessionId: parentId }),
    });
    assert.equal(result.status, "completed");
    for (const names of [childToolNames, childToolNamesAfterRefresh]) {
      assert.ok(!names.includes(RESPOND_TO_COORDINATOR_TOOL_NAME));
      assert.ok(!names.includes(MEMORY_SEARCH_TOOL_NAME));
      assert.ok(!names.includes(MEMORY_HISTORY_TOOL_NAME));
      assert.ok(!names.includes(MEMORY_REVIEW_TOOL_NAME));
    }
  } finally {
    AgentRuntime.prototype.executeTurn = originalExecuteTurn;
  }
});

test("background subagents expose RespondToCoordinator and read-only Project Memory when parent memory is enabled", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-subagent-bg-mem-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  let observedMemoryRoot: string | undefined;
  const fileSystemPort = {
    projectMemory: {
      listChanges: async (rootDir: string) => {
        observedMemoryRoot = rootDir;
        return [];
      },
      listReviews: async () => [],
    },
  } as unknown as FileSystemPort;

  const parentId = createSessionId("caps-parent-with-mem");
  let sequence = 0;
  const parent = new AgentRuntime(
    parentId,
    {
      workingDirectory: root,
      workspacePath: root,
      mode: "yolo",
      modelSelection: { providerId: "fixture", modelId: "fixture" },
      memory: {
        enabled: true,
        use: true,
        cliStorageRoot: join(root, ".cli-storage"),
        storageRoot: join(root, ".storage"),
        workspaceIdentity: "mem-ws-identity",
      },
      subagents: { outputRootDir: root },
      mcp: { enabled: false },
    },
    {
      sessionStore: createTestStore(),
      eventStore: {
        append: async (event: object) => ({ ...event, sequenceNumber: ++sequence }),
        load: async () => [],
      } as never,
      fileSystemPort,
      modelFactory: () => dummyModel,
      resolveGitContext: async () => ({ status: "available", partial: false, repositories: [] }),
      resolveGitAccount: async () => ({ status: "error", error: "git-account-scope-unavailable" }),
    },
  );

  const inspected = Promise.withResolvers<{
    beforeRefresh: string[];
    afterRefresh: string[];
    historySuccess: boolean;
    historyError?: string;
    memoryWorkspaceIdentity: string | undefined;
  }>();
  const originalExecuteTurn = AgentRuntime.prototype.executeTurn;
  AgentRuntime.prototype.executeTurn = async function () {
    try {
      const child = this as unknown as AgentRuntimeInternal;
      const beforeRefresh = child.getTools(dummyModel).map((tool) => tool.name);
      refreshBranchAwareBuiltInTools(child);
      const afterRefresh = child.getTools(dummyModel).map((tool) => tool.name);
      const historyExec = await child.executor.execute(
        {
          id: "call_mem_hist" as never,
          name: MEMORY_HISTORY_TOOL_NAME,
          input: { action: "list" },
        },
        { traceContext: child.rootTraceContext },
      );
      inspected.resolve({
        beforeRefresh,
        afterRefresh,
        historySuccess: historyExec.success,
        historyError: historyExec.error?.message ?? JSON.stringify(historyExec),
        memoryWorkspaceIdentity: child.config.memory?.workspaceIdentity,
      });
      return { response: "ok", events: [], traceId: child.rootTraceContext.traceId } as never;
    } catch (error) {
      inspected.reject(error);
      throw error;
    }
  };

  const settled = Promise.withResolvers<void>();
  const unsubscribeSettled = (
    parent as unknown as AgentRuntimeInternal
  ).runtimeTaskRegistry.subscribeTaskSettled?.(() => {
    settled.resolve();
  });
  try {
    const started = await (parent as unknown as AgentRuntimeInternal).subagentPort!.start!({
      sessionId: parentId,
      agentType: "general-purpose",
      description: "background capabilities",
      prompt: "inspect background tools",
      parentToolCallId: "tc-bg",
      workingDirectory: join(root, "sub"),
      workspaceRoot: root,
      trace: createRootTraceContext({ sessionId: parentId }),
    });
    assert.ok(started.agentId);
    const { beforeRefresh, afterRefresh, historySuccess, historyError, memoryWorkspaceIdentity } =
      await inspected.promise;
    assert.equal(historySuccess, true, historyError);
    assert.ok(observedMemoryRoot && observedMemoryRoot.includes(".cli-storage"));
    assert.equal(memoryWorkspaceIdentity, "mem-ws-identity");
    for (const names of [beforeRefresh, afterRefresh]) {
      assert.ok(names.includes(RESPOND_TO_COORDINATOR_TOOL_NAME));
      assert.ok(names.includes(MEMORY_SEARCH_TOOL_NAME));
      assert.ok(names.includes(MEMORY_HISTORY_TOOL_NAME));
      assert.ok(
        !names.includes(MEMORY_REVIEW_TOOL_NAME),
        "subagents must never expose write/maintenance MemoryReview",
      );
    }
    await settled.promise;
  } finally {
    unsubscribeSettled?.();
    AgentRuntime.prototype.executeTurn = originalExecuteTurn;
    await parent.beginShutdown();
  }

  const formatted = respondToCoordinatorToolEntry.formatModelContent!({
    status: "success",
    responseId: "response_1",
    message: "Response was queued for the coordinator.",
  });
  assert.match(formatted, /If your assigned task is already complete/u);
  assert.match(formatted, /emit your final assistant message now/u);
});
