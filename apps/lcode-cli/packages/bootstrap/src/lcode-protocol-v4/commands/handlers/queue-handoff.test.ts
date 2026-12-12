import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type TurnInputIntentMetadata } from "@lcode/contracts";
import type { SendInputOptions } from "../../../app/types.js";
import type { QueueItem, CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import type { V4CommandCoreHost, V4SessionRecordView } from "../types.js";
import { V4CommandExecutor } from "../executor.js";

const selection = {
  providerId: "new-provider",
  modelId: "new-model",
  options: { reasoningLevel: "max", speed: "fast" },
};
const promptInstruction = {
  planId: "fixture-plan",
  title: "Review model",
  promptId: "fixture-prompt",
  promptTitle: "Review",
  version: 1,
  content: "Check the result.",
  selection,
};

function fixture(failStart = false, finalizationDelayMs = 0, controlled = false) {
  const transitions: string[] = [];
  let done = Promise.withResolvers<never>();
  let settled = Promise.withResolvers<void>();
  let observe: SendInputOptions["onEvent"];
  let foregroundId: string | undefined = "old-execution";
  let coreStopped = false;
  let foregroundIdle = false;
  let reserved = false;
  let removed = false;
  let released = false;
  let starts = 0;
  let receivedIntent: TurnInputIntentMetadata | undefined;
  const controller = new AbortController();
  const item: QueueItem = {
    queueItemId: "queue-original",
    sourceCommandId: "original",
    clientId: "client",
    kind: "sendText",
    text: "replace avatar",
    attachments: [],
    modelSelection: selection,
    promptInstruction,
    order: { admissionSeq: 1, queuePosition: 0 },
    delivery: { requested: "queue", admitted: "queue" },
    steer: { state: "notRequested" },
    dispatch: { state: "queued" },
    admittedAt: 1,
  };
  const record = {
    workspace: { workspacePath: "/fixture" },
    traceContext: { traceId: "trace-queue" },
    persistence: "immediate",
    activeAbortController: controller,
    app: {
      sessionId: "session",
      readTarget: async () => null,
      runtime: {
        acquireForegroundPromotionLease: () => ({ kind: "acquired" }),
        releaseForegroundPromotionLease: () => {
          released = true;
          return true;
        },
        stopActiveForegroundExecution: () => {
          coreStopped = true;
          return { kind: "stopped", foregroundExecutionId: foregroundId };
        },
        getActiveForegroundExecutionId: () => foregroundId,
        isForegroundExecutionIdleForPromotion: () => foregroundIdle,
      },
      reserveQueueItem: async () => {
        if (reserved) return false;
        reserved = true;
        return true;
      },
      setQueueAutoDrain: async (value: boolean) => {
        transitions.push(`drain:${value}`);
      },
      releaseQueueItemReservation: async (id: string, reservation: string) => {
        transitions.push(`release:${id}:${reservation}`);
        reserved = false;
        return true;
      },
      markQueueItemPromoting: async () => true,
      removeQueueItem: async () => {
        transitions.push("remove");
        removed = true;
        return true;
      },
      sendInput: async (_input: unknown, options: SendInputOptions) => {
        assert.equal(record.activeAbortController, undefined);
        assert.equal(foregroundId, undefined);
        assert.equal(foregroundIdle, true);
        assert.equal(options.inputId, item.sourceCommandId);
        receivedIntent = options.intent;
        starts += 1;
        if (failStart) throw new Error("new model unavailable");
        if (controlled) {
          observe = options.onEvent;
          done = Promise.withResolvers<never>();
          settled = Promise.withResolvers<void>();
          return { kind: "started_turn", turnId: "new-turn", completion: done.promise };
        }
        return {
          kind: "started_turn",
          turnId: "new-turn",
          completion: Promise.resolve({ events: [] }),
        };
      },
    },
  } as unknown as V4SessionRecordView;
  // 外层操作还持有自己的取消域；只有两层都取消，真实 finally 才能完成交接。
  controller.signal.addEventListener(
    "abort",
    () => {
      assert.equal(coreStopped, true);
      foregroundId = undefined;
      record.activeAbortController = undefined;
      if (finalizationDelayMs > 0) {
        setTimeout(() => {
          foregroundIdle = true;
        }, finalizationDelayMs);
      } else {
        foregroundIdle = true;
      }
    },
    { once: true },
  );
  const host = {
    getRecord: () => record,
    getQueueItem: () => item,
    cancelInputCommand: async () => {
      transitions.push("cancel");
    },
    afterLegacyStateMutation: async (_record, reason) => {
      if (reason === "prompt_failed") settled.resolve();
    },
  } as V4CommandCoreHost;
  const envelope: CommandEnvelope = {
    type: "sendQueuedNow",
    commandId: "promotion",
    clientId: "client",
    sessionId: "session",
    payload: { queueItemId: item.queueItemId },
    issuedAt: 1,
  };
  return {
    host,
    envelope,
    transitions,
    state: () => ({ reserved, removed, released, starts, receivedIntent }),
    async emit(type: SessionEventType, code?: string) {
      await observe?.({
        type,
        turnId: "new-turn",
        payload: { inputId: "original", turnPhase: "checkout_execution_lease", error: { code } },
      } as never);
    },
    async fail() {
      done.reject(new Error("Turn execution failed"));
      await settled.promise;
    },
  };
}

test("checkout failure keeps the reserved entry in place until a successful retry starts", async () => {
  const f = fixture(false, 0, true);
  const executor = new V4CommandExecutor(f.host);
  for (const code of ["SOURCE_CHECKOUT_UNAVAILABLE", "SOURCE_CHECKOUT_CHANGED"]) {
    await executor.execute({ ...f.envelope, commandId: code });
    assert.equal(f.state().removed, false);
    assert.equal(f.state().reserved, true);
    await assert.rejects(
      executor.execute({ ...f.envelope, commandId: "duplicate" }),
      /already reserved/,
    );
    await f.emit(SessionEventType.TurnError, code);
    await f.fail();
    assert.deepEqual(f.transitions.splice(0), ["drain:false", `release:queue-original:${code}`]);
    assert.equal(f.state().reserved, false);
    assert.deepEqual(f.state().receivedIntent?.promptInstruction, promptInstruction);
  }
  await executor.execute({ ...f.envelope, commandId: "success" });
  await f.emit(SessionEventType.TurnStarted);
  assert.deepEqual(f.transitions, ["remove"]);
  assert.equal(f.state().starts, 3);
  await f.emit(SessionEventType.TurnError, "SOURCE_CHECKOUT_MISSING");
  await f.fail();
  assert.deepEqual(f.transitions, ["remove", "cancel"]);
});

test("sendQueuedNow cancels both owners and keeps the queued model and prompt", async () => {
  const f = fixture();
  await new V4CommandExecutor(f.host).execute(f.envelope);
  assert.equal(f.state().starts, 1);
  assert.equal(f.state().removed, true);
  assert.equal(f.state().released, true);
  assert.deepEqual(f.state().receivedIntent?.modelSelection, selection);
  assert.deepEqual(f.state().receivedIntent?.promptInstruction, promptInstruction);
});

test("failed handoff keeps the original queue item and releases reservation and lease", async () => {
  const f = fixture(true);
  await assert.rejects(new V4CommandExecutor(f.host).execute(f.envelope), /new model unavailable/);
  assert.equal(f.state().removed, false);
  assert.equal(f.state().reserved, false);
  assert.equal(f.state().released, true);
});

test("handoff waits for Core finalization after both cancellation owners release", async () => {
  const f = fixture(false, 40);
  await new V4CommandExecutor(f.host).execute(f.envelope);
  assert.equal(f.state().starts, 1);
  assert.equal(f.state().removed, true);
});
