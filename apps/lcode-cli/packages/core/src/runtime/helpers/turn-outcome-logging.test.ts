import assert from "node:assert/strict";
import test from "node:test";
import {
  type Logger,
  type LogContext,
  type SessionEvent,
  type TraceContext,
  SessionEventType,
} from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  appendTurnOutcomeEvent,
  createTurnCancelledError,
  createTurnFailureError,
} from "./turn-errors.js";
import { logModelNetworkStatus } from "../methods/model-status.js";

test("cancelled turn and network logs retain lifecycle facts without error severity or raw abort text", async () => {
  const logs: { level: string; message: string; context?: LogContext }[] = [];
  const record = (level: string) => (message: string, context?: LogContext) => {
    logs.push({ level, message, context });
  };
  const logger: Logger = {
    child: () => logger,
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: (message, error, context) => record("error")(message + (error?.message ?? ""), context),
  };
  const traceContext = { traceId: "trace-fixture", spanId: "span-fixture" } as TraceContext;
  const runtime = {
    logger,
    createEvent: (type: SessionEvent["type"], payload: unknown) => ({ type, payload }),
    appendEvent: async () => {},
  } as unknown as AgentRuntimeInternal;
  const events: SessionEvent[] = [];
  const params = {
    coreError: createTurnCancelledError(new Error("PRIVATE_ABORT_REASON")),
    events,
    durationMs: 12,
    turnPhase: "processing_input",
    traceContext,
    fallbackMessage: "Turn failed",
    logEvent: "turn.failed",
    logLabel: "Turn",
  };
  await appendTurnOutcomeEvent(runtime, params);
  assert.equal(events[0]?.type, SessionEventType.TurnComplete);
  assert.equal((events[0]!.payload as { resultType: string }).resultType, "cancelled");
  assert.equal(logs[0]?.level, "info");
  assert.equal(logs[0]?.context?.event, "turn.cancelled");
  assert.equal(logs[0]?.context?.status, "cancelled");
  assert.ok(!JSON.stringify(logs).includes("PRIVATE_ABORT_REASON"));
  await appendTurnOutcomeEvent(runtime, {
    ...params,
    coreError: createTurnFailureError(
      Object.assign(new Error("PRIVATE_FAILURE"), {
        context: { reason: "network_error", providerCode: "upstream_http2_stream_error" },
      }),
      undefined,
      "Turn failed",
    ),
  });
  assert.equal(events[1]?.type, SessionEventType.TurnError);
  assert.equal(logs[1]?.level, "error");
  assert.equal(logs[1]?.context?.event, "turn.failed");
  for (const reason of ["cancelled", "network_error"] as const) {
    logModelNetworkStatus.call(
      runtime,
      {
        type: "model_request_failed",
        reason,
        retryable: false,
        message: "PRIVATE_FAILURE",
        baseURL: "https://private.invalid/PRIVATE_FAILURE",
        providerErrorCode: "upstream_http2_stream_error",
        streamOutputCommitted: true,
        attempt: 1,
        maxAttempts: 1,
        timestamp: "2026-01-01T00:00:00Z",
        requestId: "request-fixture",
        providerId: "provider-fixture",
        modelId: "model-fixture",
        transport: "sse",
      },
      traceContext,
    );
  }
  assert.equal(logs[2]?.level, "info");
  assert.equal(logs[2]?.context?.event, "model.network.cancelled");
  assert.equal(logs[3]?.level, "warn");
  assert.equal(logs[3]?.context?.event, "model.network.failed");
  assert.equal(logs[1]?.context?.reason, "network_error");
  assert.equal(logs[3]?.context?.streamOutputCommitted, true);
  assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_FAILURE/);
});

test("turn.failed emits bounded non-PII errorType, causeErrorName, and causeErrorCode without leaking raw messages", async () => {
  const logs: { level: string; message: string; context?: LogContext }[] = [];
  const logger: Logger = {
    child: () => logger,
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (message, _error, context) => {
      logs.push({ level: "error", message, context });
    },
  };
  const traceContext = { traceId: "trace-diag", spanId: "span-diag" } as TraceContext;
  const runtime = {
    logger,
    createEvent: (type: SessionEvent["type"], payload: unknown) => ({ type, payload }),
    appendEvent: async () => {},
  } as unknown as AgentRuntimeInternal;

  const inner = Object.assign(new TypeError("SECRET_PROMPT_BODY /home/alice/secret.txt"), {
    code: "ERR_STREAM_PREMATURE_CLOSE",
  });
  await appendTurnOutcomeEvent(runtime, {
    coreError: createTurnFailureError(inner, undefined, "Turn execution failed"),
    events: [],
    durationMs: 25,
    turnPhase: "processing_input",
    traceContext,
    fallbackMessage: "Turn execution failed",
    logEvent: "turn.failed",
    logLabel: "Turn",
  });

  assert.equal(logs.length, 1);
  assert.equal(logs[0]?.context?.event, "turn.failed");
  assert.equal(logs[0]?.context?.reason, "unknown");
  assert.equal(logs[0]?.context?.errorType, "unknown_error");
  assert.equal(logs[0]?.context?.causeErrorName, "TypeError");
  assert.equal(logs[0]?.context?.causeErrorCode, "ERR_STREAM_PREMATURE_CLOSE");
  assert.doesNotMatch(JSON.stringify(logs), /SECRET_PROMPT_BODY|secret\.txt/);
});
