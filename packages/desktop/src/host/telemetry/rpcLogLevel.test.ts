import assert from "node:assert/strict";
import test from "node:test";
import { LCODE_AGENT_PROVIDER_NOT_READY_CODE } from "@lcode/shared";
import { LCODE_AGENT_RUNTIME_UNAVAILABLE_CODE } from "@lcode/services";
import { resolveRpcLogLevel, shouldIgnoreClosedFlowStateError } from "./rpcLogLevel.js";

test("downgrades expected passive existing-only runtime unavailable subscriptions to debug", () => {
  const unavailable = Object.assign(new Error("runtime unavailable"), {
    code: LCODE_AGENT_RUNTIME_UNAVAILABLE_CODE,
  });
  assert.equal(
    resolveRpcLogLevel("[rpc:call] lcode-agent.subscribeSessionsIndexV4 FAIL (1.2ms)", unavailable),
    "debug",
  );
  assert.equal(
    resolveRpcLogLevel(
      "[rpc:call] lcode-agent.subscribeWorkspaceConfigV4 FAIL (1.2ms)",
      unavailable,
    ),
    "debug",
  );
  assert.equal(
    resolveRpcLogLevel(
      "[rpc:call] lcode-agent.subscribeSessionsIndexV4 FAIL (1.2ms)",
      new Error("unexpected failure"),
    ),
    "warn",
  );
});

test("preserves existing provider-not-ready and background polling log levels", () => {
  const notReady = Object.assign(new Error("not ready"), {
    code: LCODE_AGENT_PROVIDER_NOT_READY_CODE,
  });
  assert.equal(
    resolveRpcLogLevel(
      "[rpc:call] lcode-session.getWorkspaceRuntimeIdentity FAIL (2.0ms)",
      notReady,
    ),
    "info",
  );
  assert.equal(
    resolveRpcLogLevel("[rpc:call] lcode-agent.backgroundBashOutputV4 OK (0.5ms)"),
    "debug",
  );
});

test("ignores expected closed flow state forwarding errors during host disposal", () => {
  assert.equal(shouldIgnoreClosedFlowStateError("closed", true, "any error"), true);
  assert.equal(
    shouldIgnoreClosedFlowStateError("closed", false, "LCode Protocol client disposed"),
    true,
  );
  assert.equal(
    shouldIgnoreClosedFlowStateError("closed", false, "unexpected transport err"),
    false,
  );
  assert.equal(
    shouldIgnoreClosedFlowStateError("saturated", true, "LCode Protocol client disposed"),
    false,
  );
});
