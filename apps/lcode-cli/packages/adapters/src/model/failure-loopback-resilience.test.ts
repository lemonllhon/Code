import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "ai";
import {
  ModelErrorCode,
  ModelFailureReason,
  ModelTransportKind,
  type Logger,
  type LogContext,
} from "@lcode/contracts";
import { classifyModelFailure } from "./failure-classifier.js";
import { getErrorCode } from "./failure-inspection.js";
import { createRoutingFeedback } from "./routing-feedback.js";
import { publishModelStatus } from "./runner-status.js";
import { modelFailureAttributionFields } from "./runner-telemetry.js";

function createTestLogger() {
  const entries: Array<{ level: string; message: string; context?: LogContext }> = [];
  const logger: Logger = {
    debug(message, context) {
      entries.push({ level: "debug", message, context });
    },
    info(message, context) {
      entries.push({ level: "info", message, context });
    },
    warn(message, context) {
      entries.push({ level: "warn", message, context });
    },
    error(message, _err, context) {
      entries.push({ level: "error", message, context });
    },
    child() {
      return logger;
    },
  };
  return { logger, entries };
}

test("getErrorCode unwraps AggregateError.errors when outer cause has empty or missing code", () => {
  const eacces = Object.assign(new Error("connect EACCES 127.0.0.1:50012"), { code: "EACCES" });
  const refused = Object.assign(new Error("connect ECONNREFUSED ::1:50012"), {
    code: "ECONNREFUSED",
  });
  const aggregate = new AggregateError([eacces, refused], "");
  const fetchErr = new TypeError("fetch failed", { cause: aggregate });
  const apiErr = new APICallError({
    message: "Cannot connect to API: ",
    url: "http://127.0.0.1:50012/v1/responses",
    requestBodyValues: {},
    cause: fetchErr,
    isRetryable: true,
  });

  assert.equal(getErrorCode(apiErr), "EACCES");
});

test("classifyModelFailure classifies loopback EACCES, AggregateError, SocketError, HTTPParserError, and UND_ERR_DESTROYED as NetworkError instead of ServerError", () => {
  const cases: Array<{ name: string; error: unknown }> = [
    {
      name: "Windows excluded port EACCES wrapped by AI SDK APICallError",
      error: new APICallError({
        message: "Cannot connect to API: connect EACCES 127.0.0.1:50021",
        url: "http://127.0.0.1:50021/v1/responses",
        requestBodyValues: {},
        cause: Object.assign(new Error("connect EACCES 127.0.0.1:50021"), { code: "EACCES" }),
        isRetryable: true,
      }),
    },
    {
      name: "AggregateError without outer code wrapped by AI SDK APICallError",
      error: new APICallError({
        message: "Cannot connect to API: ",
        url: "http://localhost:50021/v1/chat/completions",
        requestBodyValues: {},
        cause: new AggregateError([
          Object.assign(new Error("connect EACCES"), { code: "EACCES" }),
          Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
        ]),
        isRetryable: true,
      }),
    },
    {
      name: "HTTPParserError without POSIX errno on port collision",
      error: new APICallError({
        message: "Cannot connect to API: Response does not match the HTTP/1.1 protocol",
        url: "http://127.0.0.1:50021/v1/responses",
        requestBodyValues: {},
        cause: Object.assign(new Error("Response does not match the HTTP/1.1 protocol"), {
          name: "HTTPParserError",
        }),
        isRetryable: true,
      }),
    },
    {
      name: "UND_ERR_DESTROYED from closed undici pool",
      error: new TypeError("fetch failed", {
        cause: Object.assign(new Error("The client is destroyed"), {
          name: "ClientDestroyedError",
          code: "UND_ERR_DESTROYED",
        }),
      }),
    },
    {
      name: "Bare TypeError('fetch failed') without statusCode",
      error: new TypeError("fetch failed"),
    },
  ];

  for (const { name, error } of cases) {
    const classified = classifyModelFailure(error);
    assert.equal(
      classified.reason,
      ModelFailureReason.NetworkError,
      `${name} 应归类为 NetworkError 而非 ${classified.reason} (${classified.message})`,
    );
    assert.equal(classified.code, ModelErrorCode.ModelRequestFailed, name);
    assert.equal(classified.retryable, true, name);
    const attribution = modelFailureAttributionFields(error, classified, "connect");
    assert.equal(attribution.exceptionKind, "transport", name);
  }
});

test("classifyModelFailure preserves non-retryable TlsError even when wrapped in AggregateError", () => {
  const tlsLeaf = Object.assign(new Error("self-signed certificate"), {
    code: "DEPTH_ZERO_SELF_SIGNED_CERT",
  });
  const wrapped = new TypeError("fetch failed", {
    cause: new AggregateError([tlsLeaf]),
  });
  const classified = classifyModelFailure(wrapped);
  assert.equal(classified.reason, ModelFailureReason.TlsError);
  assert.equal(classified.retryable, false);
});

test("routing feedback and model.request.failed log sanitized causeCode and causeType without leaking raw message or secret", async () => {
  const secretToken = "secret-bearer-ticket-998877";
  const secretPath = "C:/Users/PrivateUser/secret-endpoint";
  const rawCause = Object.assign(new Error(`connect EACCES ${secretToken} ${secretPath}`), {
    name: "SocketError",
    code: "EACCES",
  });
  const fetchError = new TypeError("fetch failed", { cause: rawCause });

  const { logger: feedbackLogger, entries: feedbackEntries } = createTestLogger();
  const feedback = createRoutingFeedback(
    async () => {
      throw fetchError;
    },
    "http://127.0.0.1:50099/v1",
    secretToken,
    feedbackLogger,
  );
  await feedback({ outcome: "failed" });

  assert.equal(feedbackEntries.length, 1);
  assert.equal(feedbackEntries[0]?.context?.causeCode, "EACCES");
  assert.equal(feedbackEntries[0]?.context?.causeType, "SocketError");
  assert.doesNotMatch(JSON.stringify(feedbackEntries), new RegExp(secretToken));
  assert.doesNotMatch(JSON.stringify(feedbackEntries), /PrivateUser/);

  const { logger: statusLogger, entries: statusEntries } = createTestLogger();
  const classified = classifyModelFailure(fetchError);
  await publishModelStatus(
    {
      type: "model_request_failed",
      attempt: 1,
      maxAttempts: 3,
      durationMs: 8,
      errorCode: classified.code,
      errorPhase: "connect",
      message: classified.message,
      modelId: "gpt-6.2-astra" as never,
      providerId: "oauth:plugin-lemon-codex" as never,
      providerKind: "openai",
      reason: classified.reason,
      requestHeaderCount: 1,
      requestHeaders: {},
      requestId: "req-1",
      retryable: true,
      sessionId: "sess-1" as never,
      spanId: "span-1",
      streamOutputCommitted: false,
      timestamp: new Date().toISOString(),
      traceId: "trace-1" as never,
      transport: ModelTransportKind.Sse,
    },
    {
      logger: statusLogger,
      failureError: fetchError,
    },
  );

  assert.equal(statusEntries.length, 1);
  assert.equal(statusEntries[0]?.context?.causeCode, "EACCES");
  assert.equal(statusEntries[0]?.context?.causeType, "SocketError");
  assert.doesNotMatch(JSON.stringify(statusEntries), new RegExp(secretToken));
  assert.doesNotMatch(JSON.stringify(statusEntries), /PrivateUser/);
});
