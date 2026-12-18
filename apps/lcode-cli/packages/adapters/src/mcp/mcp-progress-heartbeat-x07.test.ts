import assert from "node:assert/strict";
import test from "node:test";
import { callToolOnClient } from "./adapter-calls.js";
import { DEFAULT_MCP_MAX_TOTAL_TIMEOUT_MS } from "./adapter-types.js";

test("X07 callToolOnClient always provides onprogress + resetTimeoutOnProgress + maxTotalTimeout so SDK emits progressToken", async () => {
  let capturedOptions: Record<string, unknown> | undefined;
  const receivedProgress: Array<{ progress: number; total?: number; message?: string }> = [];

  const fakeClient = {
    async callTool(_params: unknown, options?: Record<string, unknown>) {
      capturedOptions = options;
      const onprogress = options?.onprogress as
        | ((p: { progress: number; total?: number; message?: string }) => void)
        | undefined;
      assert.equal(typeof onprogress, "function");
      onprogress?.({ progress: 1, total: 3, message: "heartbeat-15s" });
      onprogress?.({ progress: 2, total: 3, message: "heartbeat-30s" });
      return { content: [{ type: "text", text: "done" }] };
    },
  };

  const fakeContext = {
    records: new Map(),
    reconnectForCall: async () => undefined,
    callToolOnClient,
    recoverToolCallAuthorization: async () => ({ content: [] }),
    takeServerRequestId: () => undefined,
    connectServer: async () => {
      throw new Error("unused");
    },
    ensureToolCallAuthorizationRecovery: () => {
      throw new Error("unused");
    },
  };

  const result = await callToolOnClient.call(
    fakeContext as never,
    fakeClient as never,
    { serverName: "demo", toolName: "long_op", arguments: {} },
    30_000,
    undefined,
    {
      onProgress: (p) => receivedProgress.push(p),
    },
  );

  assert.equal(result.content[0]?.text, "done");
  assert.equal(capturedOptions?.resetTimeoutOnProgress, true);
  assert.equal(capturedOptions?.timeout, 30_000);
  assert.equal(capturedOptions?.maxTotalTimeout, DEFAULT_MCP_MAX_TOTAL_TIMEOUT_MS);
  assert.equal(receivedProgress.length, 2);
  assert.equal(receivedProgress[0]?.message, "heartbeat-15s");
});
