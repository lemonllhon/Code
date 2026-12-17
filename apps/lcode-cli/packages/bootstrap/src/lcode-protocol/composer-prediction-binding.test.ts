import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType } from "@lcode/contracts";
import { generateWorkspaceText } from "./server-operations.js";
import {
  isComposerPredictionNonActivityEvent,
  resolveComposerPredictionSession,
} from "./composer-prediction-source.js";
import { collectResidencySessionIds } from "./server-memory-diagnostics.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

test("prediction binds the exact resident session and never creates a cold runtime", async () => {
  const workspace = { workspaceKey: "fixture-workspace", workspacePath: "/fixture-workspace" };
  const selection = { providerId: "fixture", modelId: "model" };
  const calls: unknown[] = [];
  const context = {
    sessions: new Map([
      [
        "first-other-session",
        {
          workspace,
          app: {
            generateWorkspaceText: async () =>
              assert.fail("Must not use the first workspace resident"),
          },
        },
      ],
      [
        "requested-session",
        {
          workspace,
          app: {
            generateWorkspaceText: async (input: unknown, options: unknown) => {
              calls.push({ input, options });
              return { text: "next input", selection, finishReason: "stop" };
            },
          },
        },
      ],
    ]),
    deps: { createSessionEventStore: () => assert.fail("Prediction must not create a runtime") },
  } as unknown as LCodeProtocolAgentServerContext;
  const params = {
    workspace,
    selection,
    querySource: "composer_prediction",
    composerPrediction: {
      sessionId: "requested-session",
      boundaryMessageId: "assistant-boundary",
    },
  };
  const signal = new AbortController().signal;
  assert.equal((await generateWorkspaceText(context, params, signal)).text, "next input");
  assert.deepEqual(calls, [
    {
      input: {
        selection,
        querySource: "composer_prediction",
        composerPrediction: params.composerPrediction,
      },
      options: { abortSignal: signal },
    },
  ]);
  await assert.rejects(
    generateWorkspaceText(context, {
      ...params,
      composerPrediction: { ...params.composerPrediction, sessionId: "cold-session" },
    }),
  );
  await assert.rejects(
    generateWorkspaceText(context, {
      ...params,
      workspace: {
        ...workspace,
        workspaceKey: "foreign-workspace",
        workspaceIdentity: "foreign-workspace",
      },
    }),
  );
  assert.equal(calls.length, 1);
});

test("prediction accepts worktree origin and rejects foreign identity and attachment", async () => {
  const execution = {
    workspacePath: "/worktree",
    workspaceIdentity: "execution",
    workspaceKey: "execution",
    originWorkspacePath: "/origin",
    originWorkspaceIdentity: "origin",
    remoteSessionId: "attachment-a",
  };
  let calls = 0;
  const context = {
    sessions: new Map([
      [
        "session",
        {
          workspace: execution,
          app: {
            generateWorkspaceText: async () => {
              calls++;
              return {
                text: "next",
                selection: { providerId: "fixture", modelId: "model" },
                finishReason: "stop",
              };
            },
          },
        },
      ],
    ]),
    deps: { createSessionEventStore: () => assert.fail("No cold runtime") },
  } as unknown as LCodeProtocolAgentServerContext;
  const params = {
    workspace: {
      workspacePath: "/origin",
      workspaceIdentity: "origin",
      workspaceKey: "origin",
      remoteSessionId: "attachment-a",
    },
    selection: { providerId: "fixture", modelId: "model" },
    querySource: "composer_prediction",
    composerPrediction: { sessionId: "session", boundaryMessageId: "boundary" },
  };
  assert.equal((await generateWorkspaceText(context, params)).text, "next");
  await assert.rejects(
    generateWorkspaceText(context, {
      ...params,
      workspace: { ...params.workspace, workspaceIdentity: "foreign", workspaceKey: "foreign" },
    }),
    /unavailable/,
  );
  await assert.rejects(
    generateWorkspaceText(context, {
      ...params,
      workspace: { ...params.workspace, remoteSessionId: "attachment-b" },
    }),
    /unavailable/,
  );
  assert.equal(calls, 1);
});

test("manual prediction activates a verified cold persisted session through v4Gateway and rejects ineligible cold sources without activating", async () => {
  const workspace = {
    workspacePath: "/fixture-workspace",
    workspaceIdentity: "fixture-id",
    workspaceKey: "fixture-id",
    remoteSessionId: "attachment-a",
  };
  const selection = { providerId: "fixture", modelId: "model" };
  const persistedById = new Map<string, Record<string, unknown>>([
    [
      "cold-ok",
      {
        id: "cold-ok",
        directory: "/fixture-workspace",
        path: "/fixture-workspace",
        workspaceID: "fixture-id",
        taskType: "interactive",
        time: { created: 1, updated: 2 },
      },
    ],
    [
      "cold-archived",
      {
        id: "cold-archived",
        directory: "/fixture-workspace",
        workspaceID: "fixture-id",
        taskType: "interactive",
        time: { created: 1, updated: 2, archived: 3 },
      },
    ],
    [
      "cold-child",
      {
        id: "cold-child",
        parentID: "parent-1",
        directory: "/fixture-workspace",
        workspaceID: "fixture-id",
        taskType: "subagent_child",
        time: { created: 1, updated: 2 },
      },
    ],
    [
      "cold-auto",
      {
        id: "cold-auto",
        directory: "/fixture-workspace",
        workspaceID: "fixture-id",
        taskType: "automation",
        time: { created: 1, updated: 2 },
      },
    ],
  ]);

  const sessions = new Map<string, unknown>();
  const gatewayActivations: string[] = [];
  let modelCalls = 0;
  const context = {
    sessions,
    v4Gateway: {
      ensureSessionActivated: async (sessionId: string) => {
        gatewayActivations.push(sessionId);
        sessions.set(sessionId, {
          workspace,
          app: {
            generateWorkspaceText: async () => {
              modelCalls++;
              return { text: "补充集成测试", selection, finishReason: "stop" };
            },
          },
        });
        return true;
      },
    },
    deps: {
      sessionStore: {
        getSession: async (id: string) => persistedById.get(id) ?? null,
        sessionEntries: async () => [],
      },
      createSessionEventStore: () => assert.fail("Manual prediction must not create temp app"),
    },
  } as unknown as LCodeProtocolAgentServerContext;

  const baseParams = {
    workspace,
    selection,
    querySource: "composer_prediction",
    composerPrediction: {
      sessionId: "cold-ok",
      boundaryMessageId: "assistant-1",
      trigger: "manual" as const,
    },
  };

  // 自动触发遇到冷会话仍必须直接拒绝且零激活。
  await assert.rejects(
    generateWorkspaceText(context, {
      ...baseParams,
      composerPrediction: { sessionId: "cold-ok", boundaryMessageId: "assistant-1" },
    }),
    /unavailable/,
  );
  assert.deepEqual(gatewayActivations, []);

  // 外域工作区、已归档、子会话、自动化冷会话均在激活前被拒绝。
  for (const rejected of [
    {
      ...baseParams,
      workspace: {
        ...workspace,
        workspaceIdentity: "foreign-id",
        workspaceKey: "foreign-id",
      },
    },
    {
      ...baseParams,
      composerPrediction: { ...baseParams.composerPrediction, sessionId: "cold-archived" },
    },
    {
      ...baseParams,
      composerPrediction: { ...baseParams.composerPrediction, sessionId: "cold-child" },
    },
    {
      ...baseParams,
      composerPrediction: { ...baseParams.composerPrediction, sessionId: "cold-auto" },
    },
  ]) {
    await assert.rejects(generateWorkspaceText(context, rejected), /unavailable/);
  }
  assert.deepEqual(gatewayActivations, []);

  // 合法手动触发经 v4Gateway 单飞门激活并执行在精确会话上。
  const result = await generateWorkspaceText(context, baseParams);
  assert.equal(result.text, "补充集成测试");
  assert.deepEqual(gatewayActivations, ["cold-ok"]);
  assert.equal(modelCalls, 1);

  // 未订阅于 gateway 时回退到 activateColdSession 回调。
  sessions.delete("cold-ok");
  let fallbackActivations = 0;
  const fallbackContext = { ...context, v4Gateway: undefined } as LCodeProtocolAgentServerContext;
  const resolved = await resolveComposerPredictionSession(
    fallbackContext,
    baseParams,
    async (sessionId) => {
      fallbackActivations++;
      sessions.set(sessionId, { workspace, app: {} });
    },
  );
  assert.equal(fallbackActivations, 1);
  assert.equal(resolved, sessions.get("cold-ok"));
});

test("prediction residency session id collection and non-activity model event classification", () => {
  assert.deepEqual(
    collectResidencySessionIds({
      composerPrediction: { sessionId: "sess-pred", boundaryMessageId: "m1", trigger: "manual" },
    }),
    ["sess-pred"],
  );
  assert.equal(
    isComposerPredictionNonActivityEvent({
      type: SessionEventType.ModelRequest,
      payload: { querySource: "composer_prediction" },
    } as never),
    true,
  );
  assert.equal(
    isComposerPredictionNonActivityEvent({
      type: SessionEventType.ModelComplete,
      payload: { querySource: "composer_prediction" },
    } as never),
    true,
  );
  assert.equal(
    isComposerPredictionNonActivityEvent({
      type: SessionEventType.ModelComplete,
      payload: { querySource: "main_turn" },
    } as never),
    false,
  );
});
