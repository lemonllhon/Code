import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import {
  CoreErrorType,
  createQueryId,
  createTurnId,
  SessionEventType,
  TurnMachineImpl,
} from "../deps.js";
import type {
  LogContext,
  Logger,
  ModelStreamEvent,
  SessionEvent,
  TraceContext,
  TurnCompletePayload,
  TurnErrorPayload,
} from "../deps.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";
import { completeHookBlockedTurn } from "./turn-outcomes.js";
import { completeRegularTurn } from "./turn-complete.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";

test("regular turn uses the admitted mock model and releases its abort/start ownership", async () => {
  const { runtime, storedEvents } = createMockRuntime();
  const controller = new AbortController();
  const before = getEventListeners(controller.signal, "abort").length;
  const result = await executeTurnCommand.call(runtime, "mock query", undefined, {
    abortSignal: controller.signal,
  });
  assert.equal(result.response, "Mock result");
  assert.equal(result.events.at(-1)?.type, SessionEventType.TurnComplete);
  assert.equal(
    storedEvents.filter((event) => event.type === SessionEventType.ModelRequest).length,
    1,
  );
  assert.equal(runtime.activeTurn, undefined);
  assert.equal(runtime.activeTurnStartReservation, undefined);
  assert.equal(getEventListeners(controller.signal, "abort").length, before);
});

test("cancelled mock stream persists its partial text and releases abort ownership", async () => {
  const controller = new AbortController();
  const { runtime, storedEvents } = createMockRuntime({}, async function* () {
    yield { type: "text_start", id: "partial" } satisfies ModelStreamEvent;
    yield { type: "text_delta", id: "partial", text: "partial answer" } satisfies ModelStreamEvent;
    controller.abort(new Error("test cancellation"));
    throw controller.signal.reason;
  });
  await assert.rejects(
    executeTurnCommand.call(runtime, "cancelled mock query", undefined, {
      abortSignal: controller.signal,
    }),
    (error: unknown) => (error as { type?: string }).type === CoreErrorType.TurnCancelled,
  );
  assert.ok(storedEvents.some((event) => event.type === SessionEventType.TurnComplete));
  assert.ok(!storedEvents.some((event) => event.type === SessionEventType.TurnError));
  assert.match(
    JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries()),
    /partial answer/,
  );
  assert.equal(runtime.activeTurn, undefined);
  assert.equal(runtime.activeTurnStartReservation, undefined);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("hook completion updates the same turn machine before a falsy persistence failure", async () => {
  const { runtime } = createMockRuntime();
  const turnId = createTurnId();
  const trace = { ...runtime.rootTraceContext, turnId };
  let machine = TurnMachineImpl.create(runtime.sessionId, 0, "blocked", trace.traceId, turnId);
  machine = new TurnMachineImpl(machine.start());
  const activeTurn = runtime.beginActiveTurn(turnId, trace, "regular", true);
  const order: string[] = [];
  runtime.appendEvent = async () => {
    order.push("persist");
    assert.equal(machine.isComplete(), true);
    throw false;
  };
  await assert.rejects(
    completeHookBlockedTurn.call(
      runtime,
      {
        activeTurn,
        events: [],
        options: undefined,
        startedTarget: null,
        targetRunInputID: String(turnId),
        traceId: trace.traceId,
        turnId,
        turnMachine: machine,
        turnStartedAtMs: 1,
        turnTraceContext: trace,
        userPromptHookResult: { additionalContexts: [], preventContinuation: true },
      },
      (next) => {
        machine = next;
        order.push("state");
      },
    ),
    (error) => error === false,
  );
  assert.deepEqual(order, ["state", "persist"]);
  assert.equal(activeTurn.steerable, false);
});

test("turn completion keeps admission trace when inline guide advances the model query", async () => {
  const { runtime } = createMockRuntime();
  const turnId = createTurnId();
  const admissionTrace = { ...runtime.rootTraceContext, queryId: createQueryId(), turnId };
  const guidedTrace = { ...admissionTrace, queryId: createQueryId() };
  const observed: TraceContext[] = [];
  runtime.accountTargetTurnCompletion = async (input) => {
    observed.push(input.traceContext);
  };
  runtime.appendEvent = async (_event: SessionEvent, trace: TraceContext) => {
    observed.push(trace);
  };
  const machine = new TurnMachineImpl(
    TurnMachineImpl.create(runtime.sessionId, 0, "query", admissionTrace.traceId, turnId).start(),
  );
  const state = {
    events: [],
    historyRoundCount: 1,
    modelResponse: "done",
    tokenCount: 2,
    toolCallCount: 0,
    traceId: admissionTrace.traceId,
    turnId,
    turnMachine: machine,
    // 收尾会按运行时分支代次核对本轮历史，夹具和真实模型轮提供相同的必要字段。
    turnRequestState: {
      branchGeneration: runtime.branchGeneration,
      entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
      outputTokenContinuationCount: 0,
    } satisfies RegularTurnLoopState["turnRequestState"],
    turnTraceContext: guidedTrace,
  } as unknown as RegularTurnLoopState;
  await completeRegularTurn.call(runtime, state, {
    displayInput: "query",
    options: { modelExecution: { selectionScope: "execution", memoryExtraction: "skip" } },
    shouldRetryTitleGenerationAfterTurn: false,
    startedTarget: null,
    targetRunInputID: String(turnId),
    turnStartedAtMs: 1,
    turnTraceContext: admissionTrace,
  });
  assert.deepEqual(observed, [admissionTrace, admissionTrace]);
  assert.equal(state.turnTraceContext, guidedTrace);
});

function createCapturingLogger() {
  const logs: Array<{ level: string; message: string; context?: LogContext }> = [];
  const push = (level: string) => (message: string, context?: LogContext) => {
    logs.push({ level, message, context });
  };
  const logger: Logger = {
    child: () => logger,
    debug: push("debug"),
    info: push("info"),
    warn: push("warn"),
    error: (message, _error, context) => push("error")(message, context),
  };
  return { logger, logs };
}

test("checkout lease rejection emits a single TurnError without unhandled_rejection and pauses queued autoDrain", async () => {
  const { logger, logs } = createCapturingLogger();
  const { runtime, storedEvents } = createMockRuntime({}, undefined, undefined, {
    logger,
    checkoutExecutionPort: {
      acquire: async () => {
        throw Object.assign(
          new Error("Git checkout changed from main to feat/rebrand. This session uses main."),
          { code: "SOURCE_CHECKOUT_CHANGED" },
        );
      },
    },
  });
  runtime.queueAutoDrain = true;
  runtime.queueExternalDrainActive = true;
  runtime.rebuildProjection = async () =>
    ({ pendingSteerInputs: [{ inputId: "queued-1" }] }) as never;

  await assert.rejects(
    executeTurnCommand.call(runtime, "follow up", undefined, {
      inputId: "input-checkout-mismatch",
    }),
  );

  const turnErrors = storedEvents.filter((event) => event.type === SessionEventType.TurnError);
  assert.equal(turnErrors.length, 1);
  const payload = turnErrors[0]!.payload as TurnErrorPayload;
  assert.equal(payload.inputId, "input-checkout-mismatch");
  assert.equal(payload.turnPhase, "checkout_execution_lease");
  assert.equal(payload.error.code, "SOURCE_CHECKOUT_CHANGED");
  assert.match(payload.error.message, /Git checkout changed from main to feat\/rebrand/);
  assert.equal(
    logs.some((entry) => entry.context?.event === "turn.lifecycle.unhandled_rejection"),
    false,
  );
  assert.equal(runtime.queueAutoDrain, false);
  assert.equal(runtime.queueExternalDrainActive, false);
  assert.equal(runtime.activeTurn, undefined);
  assert.equal(runtime.activeTurnStartReservation, undefined);
});

test("abort during checkout lease acquisition emits cancelled TurnComplete instead of TurnError or unhandled_rejection", async () => {
  const { logger, logs } = createCapturingLogger();
  const controller = new AbortController();
  const { runtime, storedEvents } = createMockRuntime({}, undefined, undefined, {
    logger,
    checkoutExecutionPort: {
      acquire: async ({ signal }) => {
        controller.abort(new Error("user stopped"));
        signal.throwIfAborted();
        return { release: async () => undefined };
      },
    },
  });

  await assert.rejects(
    executeTurnCommand.call(runtime, "cancelled before lease", undefined, {
      abortSignal: controller.signal,
      inputId: "input-checkout-abort",
    }),
    (error: unknown) => (error as { type?: string }).type === CoreErrorType.TurnCancelled,
  );

  assert.equal(storedEvents.filter((event) => event.type === SessionEventType.TurnError).length, 0);
  const completes = storedEvents.filter((event) => event.type === SessionEventType.TurnComplete);
  assert.equal(completes.length, 1);
  const payload = completes[0]!.payload as TurnCompletePayload;
  assert.equal(payload.resultType, "cancelled");
  assert.equal(payload.inputId, "input-checkout-abort");
  assert.equal(
    logs.some(
      (entry) =>
        entry.level === "error" || entry.context?.event === "turn.lifecycle.unhandled_rejection",
    ),
    false,
  );
  assert.equal(runtime.activeTurn, undefined);
  assert.equal(runtime.activeTurnStartReservation, undefined);
});

test("context initialization failure emits TurnError once; model creation failure does not emit duplicate TurnError", async () => {
  const { logger, logs } = createCapturingLogger();
  const { runtime, storedEvents } = createMockRuntime({}, undefined, undefined, { logger });
  runtime.ensureContextInitialized = async () => {
    throw new Error("Context store unavailable");
  };

  await assert.rejects(
    executeTurnCommand.call(runtime, "context failure", undefined, {
      inputId: "input-context-fail",
    }),
  );

  const contextErrors = storedEvents.filter((event) => event.type === SessionEventType.TurnError);
  assert.equal(contextErrors.length, 1);
  assert.equal((contextErrors[0]!.payload as TurnErrorPayload).turnPhase, "context_initialization");
  assert.match(
    (contextErrors[0]!.payload as TurnErrorPayload).error.message,
    /Context store unavailable/,
  );
  assert.equal(
    logs.some((entry) => entry.context?.event === "turn.lifecycle.unhandled_rejection"),
    false,
  );

  const modelRun = createCapturingLogger();
  const modelFixture = createMockRuntime({}, undefined, undefined, {
    logger: modelRun.logger,
    modelFactory: () => {
      throw new Error("Model unavailable");
    },
  });
  await assert.rejects(
    executeTurnCommand.call(modelFixture.runtime, "model failure", undefined, {
      inputId: "input-model-fail",
    }),
  );
  const modelErrors = modelFixture.storedEvents.filter(
    (event) => event.type === SessionEventType.TurnError,
  );
  assert.equal(modelErrors.length, 1, "model_creation 失败不得被外层重复发出第二条 TurnError");
  assert.equal((modelErrors[0]!.payload as TurnErrorPayload).turnPhase, "model_creation");
  assert.equal(
    modelRun.logs.some((entry) => entry.context?.event === "turn.lifecycle.unhandled_rejection"),
    false,
  );
});

test("outcome persistence failure still logs turn.lifecycle.unhandled_rejection", async () => {
  const { logger, logs } = createCapturingLogger();
  const { runtime } = createMockRuntime({}, undefined, undefined, {
    logger,
    checkoutExecutionPort: {
      acquire: async () => {
        throw new Error("Git checkout changed");
      },
    },
  });
  runtime.appendEvent = async () => {
    throw new Error("SQLite disk full");
  };

  await assert.rejects(
    executeTurnCommand.call(runtime, "disk full", undefined, { inputId: "input-disk-full" }),
    /SQLite disk full/,
  );
  assert.equal(
    logs.some((entry) => entry.context?.event === "turn.lifecycle.unhandled_rejection"),
    true,
  );
});

test("/compact and /rewind emit TurnError when ensureSessionPersisted fails before inner try, and log unhandled_rejection if outcome append fails", async () => {
  for (const [commandText, expectedPhase] of [
    ["/compact", "compact"],
    ["/rewind status", "rewind"],
  ] as const) {
    const { logger, logs } = createCapturingLogger();
    const { runtime, storedEvents } = createMockRuntime({}, undefined, undefined, { logger });
    runtime.ensureSessionPersisted = async () => {
      throw new Error(`${expectedPhase} session persistence failed`);
    };

    await assert.rejects(
      executeTurnCommand.call(runtime, commandText, undefined, {
        inputId: `input-${expectedPhase}-persist-fail`,
      }),
    );

    const turnErrors = storedEvents.filter((event) => event.type === SessionEventType.TurnError);
    assert.equal(turnErrors.length, 1);
    const payload = turnErrors[0]!.payload as TurnErrorPayload;
    assert.equal(payload.turnPhase, expectedPhase);
    assert.equal(payload.inputId, `input-${expectedPhase}-persist-fail`);
    assert.equal(
      logs.some((entry) => entry.context?.event === "turn.lifecycle.unhandled_rejection"),
      false,
    );
  }

  // 若子命令自身连 TurnError 都持久化失败，外层仍保留 turn.lifecycle.unhandled_rejection 告警且不重复再发 regular TurnError
  const broken = createCapturingLogger();
  const brokenFixture = createMockRuntime({}, undefined, undefined, { logger: broken.logger });
  brokenFixture.runtime.ensureSessionPersisted = async () => {
    throw new Error("compact persistence failed");
  };
  let appendCalls = 0;
  brokenFixture.runtime.appendEvent = async () => {
    appendCalls += 1;
    throw new Error("eventStore offline");
  };
  await assert.rejects(
    executeTurnCommand.call(brokenFixture.runtime, "/compact", undefined, {
      inputId: "input-compact-broken-store",
    }),
    /eventStore offline/,
  );
  assert.equal(appendCalls, 1, "外层不得在子命令终态写入失败后重复调用 failRegularTurn 再次落库");
  assert.equal(
    broken.logs.some((entry) => entry.context?.event === "turn.lifecycle.unhandled_rejection"),
    true,
  );
});

test("failRegularTurn still emits TurnError and conservatively pauses autoDrain when rebuildProjection throws", async () => {
  const { logger, logs } = createCapturingLogger();
  const { runtime, storedEvents } = createMockRuntime({}, undefined, undefined, {
    logger,
    checkoutExecutionPort: {
      acquire: async () => {
        throw new Error("Git checkout changed from main to feat/x");
      },
    },
  });
  runtime.queueAutoDrain = true;
  runtime.queueExternalDrainActive = true;
  runtime.rebuildProjection = async () => {
    throw new Error("projection store corrupted");
  };

  await assert.rejects(
    executeTurnCommand.call(runtime, "follow up", undefined, {
      inputId: "input-projection-throw",
    }),
  );

  const turnErrors = storedEvents.filter((event) => event.type === SessionEventType.TurnError);
  assert.equal(turnErrors.length, 1);
  assert.equal((turnErrors[0]!.payload as TurnErrorPayload).inputId, "input-projection-throw");
  assert.equal(runtime.queueAutoDrain, false);
  assert.equal(runtime.queueExternalDrainActive, false);
  assert.equal(
    logs.some((entry) => entry.context?.event === "turn.failure_queue_pause_projection_failed"),
    true,
  );
  assert.equal(
    logs.some((entry) => entry.context?.event === "turn.lifecycle.unhandled_rejection"),
    false,
  );
});

test("/compact error and /rewind error/cancel pause runtime queueAutoDrain to match V4 projection", async () => {
  for (const [commandText, expectedPhase] of [
    ["/compact", "compact"],
    ["/rewind status", "rewind"],
  ] as const) {
    const { logger } = createCapturingLogger();
    const { runtime, storedEvents } = createMockRuntime({}, undefined, undefined, { logger });
    runtime.queueAutoDrain = true;
    runtime.queueExternalDrainActive = true;
    runtime.rebuildProjection = async () =>
      ({ pendingSteerInputs: [{ inputId: "queued-after-subcmd" }] }) as never;
    runtime.ensureSessionPersisted = async () => {
      throw new Error(`${expectedPhase} failed with queued input`);
    };

    await assert.rejects(
      executeTurnCommand.call(runtime, commandText, undefined, {
        inputId: `input-${expectedPhase}-queue-pause`,
      }),
    );
    assert.equal(
      storedEvents.filter((event) => event.type === SessionEventType.TurnError).length,
      1,
    );
    assert.equal(runtime.queueAutoDrain, false);
    assert.equal(runtime.queueExternalDrainActive, false);
  }

  // /rewind 取消同样暂停队列自动 drain；若声明 preserveQueueAutoDrainOnCancel 则保留。
  for (const preserve of [false, true]) {
    const controller = new AbortController();
    const { runtime, storedEvents } = createMockRuntime({});
    runtime.queueAutoDrain = true;
    runtime.queueExternalDrainActive = true;
    runtime.activeForegroundExecution = {
      foregroundExecutionId: "fg-rewind",
      preserveQueueAutoDrainOnCancel: preserve,
    } as never;
    runtime.rebuildProjection = async () =>
      ({ pendingSteerInputs: [{ inputId: "queued-during-rewind" }] }) as never;
    runtime.ensureSessionPersisted = async () => {
      controller.abort(new Error("stop rewind"));
      throw new Error("stop rewind");
    };

    await assert.rejects(
      executeTurnCommand.call(runtime, "/rewind status", undefined, {
        abortSignal: controller.signal,
        inputId: `input-rewind-cancel-${String(preserve)}`,
      }),
    );
    const completes = storedEvents.filter((event) => event.type === SessionEventType.TurnComplete);
    assert.equal(completes.length, 1);
    assert.equal(
      (completes[0]!.payload as TurnCompletePayload).preserveQueueAutoDrainOnCancel,
      preserve ? true : undefined,
    );
    assert.equal(runtime.queueAutoDrain, preserve);
    assert.equal(runtime.queueExternalDrainActive, preserve);
  }
});
