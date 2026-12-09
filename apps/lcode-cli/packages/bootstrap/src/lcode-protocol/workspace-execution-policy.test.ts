import assert from "node:assert/strict";
import test from "node:test";
import { createRootTraceContext } from "@lcode/contracts";
import { requestSessionRuntimePreferences } from "./runtime-preferences.js";
import { createWorkspaceLCodeApp } from "./workspace-model-runtime.js";
import type { LCodeAppOptions } from "../app/types.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

test("a no-session workspace App reads the same Host global preferences through its App identity", async () => {
  let captured: LCodeAppOptions | undefined;
  const calls: { method: string; params: unknown }[] = [];
  const policy = { context: { mode: "custom", targetTokens: 96000 }, privacy: { emails: true } };
  const context = {
    deps: {
      createLCodeApp: async (input: LCodeAppOptions) => {
        captured = input;
        return {};
      },
    },
    requestClient: async (method: string, params: unknown) => {
      calls.push({ method, params });
      return { providerExecutionPolicy: policy, privacyProtectionEnabled: true };
    },
  } as unknown as LCodeProtocolAgentServerContext;
  await createWorkspaceLCodeApp(
    context,
    { workspaceKey: "fixture", workspacePath: "fixture" } as never,
    { providerRuntimeHeadersPort: {} as never },
  );
  assert.ok(captured?.sessionId);
  const preferences = await captured.resolveProviderExecutionPolicy!(createRootTraceContext());
  assert.deepEqual(preferences, { policy, privacyProtectionEnabled: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.params, { sessionId: captured.sessionId, scope: "user-execution" });
});

test("workspace App preserves an existing session resolver instead of opening a second preference path", async () => {
  let captured: LCodeAppOptions | undefined;
  const resolver = async () => ({ privacyProtectionEnabled: false });
  const context = {
    deps: {
      createLCodeApp: async (input: LCodeAppOptions) => {
        captured = input;
        return {};
      },
    },
    requestClient: async () => {
      throw Error("unexpected second path");
    },
  } as unknown as LCodeProtocolAgentServerContext;
  await createWorkspaceLCodeApp(
    context,
    { workspaceKey: "fixture", workspacePath: "fixture" } as never,
    { providerRuntimeHeadersPort: {} as never, resolveProviderExecutionPolicy: resolver },
  );
  assert.equal(captured?.resolveProviderExecutionPolicy, resolver);
});

test("requestSessionRuntimePreferences coalesces concurrent and same-trace requests while refreshing on a new turn trace", async () => {
  let rpcCount = 0;
  let currentMemoryEnabled = false;
  const context = {
    requestClient: async () => {
      rpcCount += 1;
      await new Promise((resolve) => setImmediate(resolve));
      return {
        askUserQuestionAutoResolutionEnabled: true,
        memoryEnabled: currentMemoryEnabled,
        modelContextBudgetStrategy: "adaptive",
        nativeSearchEnhancementsEnabled: true,
        sessionRecallEnabled: false,
      };
    },
  } as unknown as LCodeProtocolAgentServerContext;

  const sessionId = "sess_coalesce_1" as never;
  // 同一轮 traceId 下并发与后续串行调用共享单次 Host RPC（解决单轮远端消息连续 4 次 user-execution 往返）。
  const [r1, r2] = await Promise.all([
    requestSessionRuntimePreferences(context, sessionId, "user-execution", { traceId: "turn-1" }),
    requestSessionRuntimePreferences(context, sessionId, "user-execution", { traceId: "turn-1" }),
  ]);
  const r3 = await requestSessionRuntimePreferences(context, sessionId, "user-execution", {
    traceId: "turn-1",
  });
  assert.equal(rpcCount, 1);
  assert.equal(r1.memoryEnabled, false);
  assert.equal(r2.memoryEnabled, false);
  assert.equal(r3.memoryEnabled, false);

  // 下一轮新 traceId 必须重新向 Host 拉取最新权威偏好，不能读取旧轮次缓存。
  currentMemoryEnabled = true;
  const nextTurn = await requestSessionRuntimePreferences(context, sessionId, "user-execution", {
    traceId: "turn-2",
  });
  assert.equal(rpcCount, 2);
  assert.equal(nextTurn.memoryEnabled, true);
});
