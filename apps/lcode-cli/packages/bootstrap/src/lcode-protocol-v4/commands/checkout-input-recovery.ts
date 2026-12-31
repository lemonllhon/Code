import {
  SessionEventType,
  type SessionEvent,
  type TurnErrorPayload,
  type TurnInputIntentMetadata,
} from "@lcode/contracts";
import type { TurnAttachment } from "@lcode/core";
import type { V4SessionRecordView } from "./types.js";

export type CheckoutInputRecovery = "defer" | { reservationId: string };

const checkoutErrors = new Set([
  "SOURCE_CHECKOUT_CHANGED",
  "SOURCE_CHECKOUT_MISSING",
  "SOURCE_CHECKOUT_UNAVAILABLE",
]);

export function sourceCheckoutFailureCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && checkoutErrors.has(code) ? code : undefined;
}

function checkoutFailureCode(event: SessionEvent): string | undefined {
  if (event.type !== SessionEventType.TurnError) return undefined;
  const { turnPhase, error } = event.payload as TurnErrorPayload;
  return turnPhase === "checkout_execution_lease" ? sourceCheckoutFailureCode(error) : undefined;
}

// admission 早于检出校验。原项留在 promoting，直到本次输入确实启动，避免失败后按新 ID 重排。
export function observeCheckoutInput(
  record: V4SessionRecordView,
  recovery: CheckoutInputRecovery,
  intent: TurnInputIntentMetadata,
  input: {
    inputId: string;
    content: string;
    attachments?: TurnAttachment[];
    toolDisallowlist?: readonly string[];
  },
) {
  const { app, traceContext } = record;
  const { queueItemId } = intent;
  let started = false;
  let failure: { code: string; turnId: SessionEvent["turnId"] } | undefined;
  let removal: Promise<boolean> | undefined;
  const remove = async () => {
    if (recovery === "defer") return;
    removal ??= app.removeQueueItem(queueItemId, {
      reason: "promoted",
      reservationId: recovery.reservationId,
      traceContext,
    });
    if (!(await removal)) throw new Error("Queue promotion could not be committed");
  };
  return {
    onEvent(event: SessionEvent) {
      if (event.type !== SessionEventType.TurnStarted && event.type !== SessionEventType.TurnError)
        return;
      if ((event.payload as { inputId?: string }).inputId !== input.inputId) return;
      if (event.type === SessionEventType.TurnStarted) {
        started = true;
        return remove();
      }
      const code = checkoutFailureCode(event);
      if (code) failure = { code, turnId: event.turnId };
    },
    remove,
    async hold(turnId: string): Promise<string | undefined> {
      if (started || !failure || failure.turnId !== turnId) return undefined;
      await app.setQueueAutoDrain(false);
      if (recovery !== "defer") {
        if (
          !(await app.releaseQueueItemReservation(queueItemId, recovery.reservationId, {
            traceContext,
          }))
        ) {
          throw new Error("Queue promotion reservation was lost");
        }
      } else {
        // 立即发送已记入输入历史；仅恢复 Core 待执行项，不能再次走提交或追加一份历史。
        const result = await app.runtime.enqueueDeferredInput({
          input: input.content,
          inputId: input.inputId,
          pendingInputId: queueItemId,
          delivery: "queue",
          intent,
          traceContext,
          attachments: input.attachments,
          toolDisallowlist: input.toolDisallowlist,
        });
        if (result.kind !== "queued") return undefined;
      }
      return failure.code;
    },
  };
}
