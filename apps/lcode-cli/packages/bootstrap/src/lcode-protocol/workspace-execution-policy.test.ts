import assert from "node:assert/strict";
import test from "node:test";
import { createRootTraceContext } from "@lcode/contracts";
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
