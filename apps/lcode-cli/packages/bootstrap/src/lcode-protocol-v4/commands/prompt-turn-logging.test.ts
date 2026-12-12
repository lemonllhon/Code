import assert from "node:assert/strict";
import test from "node:test";
import {
  CoreErrorType,
  SessionEventType,
  createCoreError,
  type SessionId,
  type SessionStorePort,
} from "@lcode/contracts";
import { queueItemIdForCommand } from "../command-inbox.js";
import { loadPersistentCommandFacts } from "../persistent-command-facts.js";
import { startPromptTurn } from "./prompt-turn.js";
import type { SendInputOptions } from "../../app/types.js";
import type { V4CommandLogger, V4SessionRecordView } from "./types.js";

for (const cancelled of [true, false]) {
  test(`V4 prompt completion logs ${cancelled ? "typed cancellation as info" : "untyped errors as warn"} and clears state`, async () => {
    const done = Promise.withResolvers<never>();
    const logs: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
    const logger: V4CommandLogger = {
      info: (message, fields) => {
        logs.push({ level: "info", message, fields });
      },
      warn: (message, fields) => {
        logs.push({ level: "warn", message, fields });
      },
    };
    const record = {
      persistence: "immediate",
      app: {
        sessionId: "session-fixture",
        sendInput: async () => ({ kind: "started", completion: done.promise }),
      },
    } as unknown as V4SessionRecordView;
    const result = await startPromptTurn({ getRecord: () => record, logger }, record, {
      content: "input",
      inputId: "input-fixture",
    });
    // 文本看起来像取消也不能冒充结构化取消；故障应继续保留 warn。
    done.reject(
      cancelled
        ? createCoreError(CoreErrorType.TurnCancelled, "PRIVATE_ABORT_REASON")
        : new Error("Turn was cancelled."),
    );
    await result.completion;
    assert.equal(logs.at(-1)?.level, cancelled ? "info" : "warn");
    assert.match(logs.at(-1)!.message, cancelled ? /cancelled/ : /failed/);
    assert.equal(record.activeAutomationId, undefined);
    if (cancelled) assert.ok(!JSON.stringify(logs).includes("PRIVATE_ABORT_REASON"));
  });
}

test("startPromptTurn settles unpromoted durable session input on background failure or cancellation", async () => {
  for (const cancelled of [false, true]) {
    const done = Promise.withResolvers<never>();
    const cancelledCalls: Array<{ sessionId: string; queueItemId: string; reason: string }> = [];
    const mutationReasons: string[] = [];
    const record = {
      persistence: "immediate",
      app: {
        sessionId: "session-pre-fail",
        sendInput: async () => ({ kind: "started", completion: done.promise }),
      },
    } as unknown as V4SessionRecordView;

    const result = await startPromptTurn(
      {
        getRecord: () => record,
        cancelInputCommand: async (sessionId, queueItemId, reason) => {
          cancelledCalls.push({ sessionId, queueItemId, reason });
        },
        afterLegacyStateMutation: async (_rec, reason) => {
          mutationReasons.push(reason);
        },
      },
      record,
      {
        content: "follow up",
        inputId: `cmd-${cancelled ? "cancel" : "fail"}`,
      },
    );

    done.reject(
      cancelled
        ? createCoreError(CoreErrorType.TurnCancelled, "stopped")
        : new Error("Git checkout changed from main to feat/other"),
    );
    await result.completion;

    assert.deepEqual(cancelledCalls, [
      {
        sessionId: "session-pre-fail",
        queueItemId: queueItemIdForCommand(`cmd-${cancelled ? "cancel" : "fail"}`),
        reason: cancelled
          ? "fault.command.turnCancelledBeforeStart"
          : "fault.command.turnFailedBeforeStart",
      },
    ]);
    assert.deepEqual(mutationReasons, ["prompt_failed"]);
  }
});

test("only an observed pre-start checkout failure returns a direct user input to the paused queue", async () => {
  for (const scenario of ["hold", "cancel", "unrelated", "later", "automation", "otherInput"]) {
    const actions: string[] = [];
    const done = Promise.withResolvers<never>();
    const intent = {
      kind: "sendText",
      queueItemId: "queue-original",
      sourceCommandId: "original",
      clientId: "client",
      text: "first",
      admissionSeq: 1,
      admittedAt: 1,
      requestedDelivery: "startNow",
      admittedDelivery: "startNow",
      modelSelection: { providerId: "provider", modelId: "model" },
    } as const;
    const record = {
      persistence: "immediate",
      app: {
        sessionId: "original-session",
        setQueueAutoDrain: async (value: boolean) => {
          actions.push(`drain:${value}`);
        },
        runtime: {
          enqueueDeferredInput: async (input: Record<string, unknown>) => {
            assert.equal(input.inputId, "original");
            assert.equal(input.pendingInputId, intent.queueItemId);
            assert.equal(input.input, "first");
            assert.deepEqual(input.intent, intent);
            assert.deepEqual(input.toolDisallowlist, ["restricted"]);
            actions.push("defer");
            return { kind: "queued" };
          },
        },
        sendInput: async (_input: unknown, options: SendInputOptions) => {
          await options.onEvent?.({
            type: SessionEventType.TurnError,
            turnId: "turn",
            payload: {
              turnPhase: scenario === "later" ? "model" : "checkout_execution_lease",
              inputId: scenario === "otherInput" ? "other" : "original",
              error: { code: scenario === "unrelated" ? "unknown" : "SOURCE_CHECKOUT_MISSING" },
            },
          } as never);
          return { kind: "started_turn", turnId: "turn", completion: done.promise };
        },
      },
    } as unknown as V4SessionRecordView;
    const result = await startPromptTurn(
      {
        getRecord: () => record,
        cancelInputCommand: async () => {
          actions.push("cancel");
        },
        afterLegacyStateMutation: async () => {
          actions.push("settled");
        },
      },
      record,
      {
        checkoutRecovery: "defer",
        inputId: "original",
        content: "first",
        intent,
        toolDisallowlist: ["restricted"],
        ...(scenario === "automation" ? { automationId: "automatic" } : {}),
      },
    );
    done.reject(
      createCoreError(
        scenario === "cancel" ? CoreErrorType.TurnCancelled : CoreErrorType.UnknownError,
        "wrapped",
      ),
    );
    await result.completion;
    assert.deepEqual(
      actions,
      scenario === "hold" ? ["drain:false", "defer", "settled"] : ["cancel", "settled"],
      scenario,
    );
  }
});

test("loadPersistentCommandFacts loads cancelled and failed session inputs without misclassifying as restart discard", async () => {
  const sessionID = "session-facts" as SessionId;
  const inputs = [
    {
      id: "qi-1",
      sessionID,
      status: "cancelled" as const,
      statusReason: "fault.command.turnFailedBeforeStart",
      delivery: "startNow" as const,
      admittedSequence: 1,
      payload: { conversationInputIntent: { sourceCommandId: "cmd-turn-failed" } },
      time: { created: 1, updated: 2 },
    },
    {
      id: "qi-2",
      sessionID,
      status: "failed" as const,
      statusReason: "shared_context_not_attachable",
      delivery: "queue" as const,
      admittedSequence: 2,
      payload: { conversationInputIntent: { sourceCommandId: "cmd-shared-ctx-failed" } },
      time: { created: 3, updated: 4 },
    },
  ];
  const store = {
    messages: async () => [],
    sessionEntries: async () => [],
    listSessionInputs: async ({ status }: { sessionID: SessionId; status?: string }) =>
      status ? inputs.filter((item) => item.status === status) : inputs,
  } as unknown as SessionStorePort;

  const facts = await loadPersistentCommandFacts(store, sessionID);
  const byId = new Map((facts.discarded ?? []).map((ack) => [ack.commandId, ack]));
  assert.equal(byId.get("cmd-turn-failed")?.status, "failed");
  assert.equal(byId.get("cmd-turn-failed")?.reasonCode, "fault.command.turnFailedBeforeStart");
  assert.equal(byId.get("cmd-shared-ctx-failed")?.status, "failed");
  assert.equal(byId.get("cmd-shared-ctx-failed")?.reasonCode, "fault.command.inputCancelled");
});
