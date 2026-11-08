import assert from "node:assert/strict";
import test from "node:test";
import { CoreErrorType, createCoreError } from "@lcode/contracts";
import { callToolOnClient } from "./adapter-calls.js";

for (const timeout of [false, true]) {
  test(`MCP ${timeout ? "timeout" : "user cancellation"} keeps its actual outcome in transport logs`, async () => {
    const controller = new AbortController();
    const logs: Array<{ level: string; context: Record<string, unknown> }> = [];
    const error = new DOMException("operation aborted", "AbortError");
    const client = {
      callTool: async () => {
        controller.abort(
          timeout ? createCoreError(CoreErrorType.ToolTimeout, "fixture deadline") : undefined,
        );
        throw error;
      },
    };
    const owner = {
      records: new Map(),
      takeServerRequestId: () => undefined,
      logger: {
        debug() {},
        info: (_message: string, context: Record<string, unknown>) =>
          logs.push({ level: "info", context }),
        warn: (_message: string, context: Record<string, unknown>) =>
          logs.push({ level: "warn", context }),
      },
    };
    await assert.rejects(
      callToolOnClient.call(
        owner as never,
        client as never,
        { serverName: "fixture", toolName: "shell", arguments: {} },
        1000,
        controller.signal,
      ),
      (e) => e === error,
    );
    assert.equal(logs.length, 1);
    assert.equal(logs[0].level, timeout ? "warn" : "info");
    assert.equal(logs[0].context.status, timeout ? "failed" : "cancelled");
    assert.equal(logs[0].context.timedOut, timeout);
  });
}
