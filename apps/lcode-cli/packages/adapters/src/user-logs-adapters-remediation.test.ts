import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createModelId,
  createModelProviderId,
  createTraceId,
  ModelErrorCode,
  ModelFailureReason,
  ModelRequestSessionType,
  ModelRetryReason,
  ModelTransportKind,
  resolveModelApiCallObservation,
  type Logger,
} from "@lcode/contracts";
import {
  isRipgrepOnlyVanishedChildEntries,
  toRipgrepScanError,
} from "./fs/ripgrep-search-target.js";
import { createMcpConnectionPool } from "./mcp/pool.js";
import {
  createStreamDiagnostics,
  logStreamFailureDiagnostics,
} from "./model/runner-diagnostics.js";
import { closeStreamIteratorBestEffort } from "./model/runner-stream-cleanup.js";

test("closeStreamIteratorBestEffort suppresses echoed primary or abort errors while warning on distinct secondary failures", async () => {
  const warnings: unknown[] = [];
  const logger: Logger = {
    child: () => logger,
    debug() {},
    info() {},
    error() {},
    warn: (_msg, ctx) => warnings.push(ctx),
  };
  const primary = new Error("Failed to process successful response");

  await closeStreamIteratorBestEffort(
    {
      next: async () => ({ done: true, value: undefined }),
      return: async () => {
        throw new Error("Failed to process successful response");
      },
    },
    {
      attempt: 1,
      logger,
      primaryError: primary,
      abortReason: new Error("Model stream attempt ended before natural EOF."),
    },
  );
  assert.equal(warnings.length, 0);

  await closeStreamIteratorBestEffort(
    {
      next: async () => ({ done: true, value: undefined }),
      return: async () => {
        throw new Error("distinct h2 transport teardown failure");
      },
    },
    {
      attempt: 1,
      logger,
      primaryError: primary,
    },
  );
  assert.equal(warnings.length, 1);
});

test("logStreamFailureDiagnostics downgrades retryable pre-output stream failures to warn", () => {
  const levels: string[] = [];
  const logger: Logger = {
    child: () => logger,
    debug() {},
    info: () => levels.push("info"),
    warn: () => levels.push("warn"),
    error: () => levels.push("error"),
  };
  const baseFailure = {
    code: ModelErrorCode.ModelRateLimited,
    message: "route-cooling",
    reason: ModelFailureReason.RouteCooling,
    retryReason: ModelRetryReason.RouteCooling,
    retryable: true,
    statusCode: 503,
  };

  const makeStatusContext = (requestId: string) => ({
    maxAttempts: 5,
    modelCall: {
      ...resolveModelApiCallObservation("main_turn", undefined),
      reasoning: {
        capability: "unknown" as const,
        effectiveControl: "unknown" as const,
        effectiveLevel: "unknown" as const,
        effectiveState: "unknown" as const,
        requestedControl: "provider_default" as const,
        requestedState: "provider_default" as const,
      },
    },
    modelId: createModelId("fixture"),
    modelRequestSessionType: ModelRequestSessionType.Main,
    providerId: createModelProviderId("fixture"),
    requestId,
    traceId: createTraceId(),
    transport: ModelTransportKind.Sse,
  });

  logStreamFailureDiagnostics({
    attempt: 2,
    canRetry: true,
    diagnostics: createStreamDiagnostics(),
    durationMs: 12,
    emittedError: false,
    emittedEvent: false,
    emittedRetryBoundaryEvent: false,
    error: new Error("route-cooling"),
    failure: baseFailure,
    logger,
    statusContext: makeStatusContext("req-1"),
  });
  assert.deepEqual(levels, ["warn"]);

  logStreamFailureDiagnostics({
    attempt: 11,
    canRetry: false,
    diagnostics: createStreamDiagnostics(),
    durationMs: 12,
    emittedError: false,
    emittedEvent: false,
    emittedRetryBoundaryEvent: false,
    error: new Error("route-cooling"),
    failure: { ...baseFailure, retryable: false },
    logger,
    statusContext: makeStatusContext("req-2"),
  });
  assert.deepEqual(levels, ["warn", "error"]);
});

test("disabled MCP servers skip pool connection creation and report disabled status", async () => {
  let createdAdapters = 0;
  const pool = createMcpConnectionPool({
    createAdapter: () => {
      createdAdapters += 1;
      throw new Error("disabled server must not allocate adapter");
    },
  });
  const lease = pool.acquireLease({ leaseId: "lease-1", sessionId: "sess-1" });
  const snap = await lease.connectConfiguredServers({
    disabledTool: {
      type: "stdio",
      command: "fixture-mcp",
      args: [],
      enabled: false,
    },
  });
  assert.equal(createdAdapters, 0);
  assert.equal(snap.statuses.disabledTool?.status, "disabled");
  assert.equal(pool.stats().activeConnections, 0);
  await lease.close();
  await pool.close();
});

test("ripgrep target helpers tolerate vanished child lockfiles and classify Win32 os error 123 as not_found", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-rg-vanished-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const vanishedStderr =
    "rg: .\\v2\\credentials.key.lock: 系统找不到指定的路径。 (os error 3)\n";
  assert.equal(await isRipgrepOnlyVanishedChildEntries(vanishedStderr, dir), true);

  const invalidSyntaxErr = await toRipgrepScanError(
    "rg: src/*.ts: 文件名、目录名或卷标语法不正确。 (os error 123)",
    join(dir, "src/*.ts"),
  );
  assert.equal(invalidSyntaxErr.code, "not_found");
});
