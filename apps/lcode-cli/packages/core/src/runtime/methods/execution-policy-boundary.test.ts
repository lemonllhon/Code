import assert from "node:assert/strict";
import test from "node:test";
import { refreshSessionShellEnvironmentForExecution } from "./session-shell-environment.js";
import type { AgentRuntimeInternal } from "../internal.js";
test("execution preferences use the common task-start boundary and discard late foreign-branch results", async () => {
  const policy = { context: { mode: "custom" as const, targetTokens: 96000 } };
  let release: (value: {
    policy: typeof policy;
    privacyProtectionEnabled: boolean;
  }) => void = () => {};
  const runtime = {
    config: {},
    sessionShellPreparationRevision: 0,
    branchGeneration: 0,
    turnNumber: 0,
    resolveSessionProviderPolicy: async () => ({ policy, privacyProtectionEnabled: true }),
  } as unknown as AgentRuntimeInternal;
  await refreshSessionShellEnvironmentForExecution(runtime, {} as never);
  assert.deepEqual(runtime.config.providerExecutionPolicy, policy);
  assert.equal(runtime.config.privacyProtectionEnabled, true);
  runtime.resolveSessionProviderPolicy = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = refreshSessionShellEnvironmentForExecution(runtime, {} as never);
  runtime.branchGeneration++;
  release({
    policy: { context: { mode: "custom", targetTokens: 64000 } },
    privacyProtectionEnabled: false,
  });
  await assert.rejects(pending, /cancelled/u);
  assert.deepEqual(runtime.config.providerExecutionPolicy, policy);
});

test("global automatic compression off prevents both candidate activation and local tool clearing", async () => {
  const { autoCompactIfNeeded } = await import("./compact.js");
  const { microcompactIfNeeded } = await import("./microcompact.js");
  const runtime = { config: {} } as AgentRuntimeInternal;
  const context = { model: { executionPolicy: { context: { enabled: false } } } } as never;
  assert.equal(
    await autoCompactIfNeeded.call(runtime, {} as never, [], undefined, context),
    "skipped",
  );
  assert.equal(
    await microcompactIfNeeded.call(runtime, {} as never, [], undefined, context),
    undefined,
  );
});

test("auxiliary preferences are frozen without rewriting the primary runtime config", async () => {
  const { workspaceExecutionPolicy } = await import("./workspace-execution-policy.js");
  const policy = { context: { mode: "custom" as const, targetTokens: 96000 } };
  const runtime = {
    config: {
      providerExecutionPolicy: { context: { targetTokens: 192000 } },
      privacyProtectionEnabled: false,
    },
    sessionId: "fixture",
    workspaceRoot: "fixture",
    branchGeneration: 2,
    resolveSessionProviderPolicy: async () => ({ policy, privacyProtectionEnabled: true }),
  } as unknown as AgentRuntimeInternal;
  const snapshot = await workspaceExecutionPolicy(runtime, {} as never);
  policy.context.targetTokens = 64000;
  assert.equal(snapshot.executionPolicyDefaults?.()?.context?.targetTokens, 96000);
  assert.equal(snapshot.privacyProtectionEnabled?.(), true);
  assert.equal(runtime.config.providerExecutionPolicy?.context?.targetTokens, 192000);
  assert.equal(runtime.config.privacyProtectionEnabled, false);
});
