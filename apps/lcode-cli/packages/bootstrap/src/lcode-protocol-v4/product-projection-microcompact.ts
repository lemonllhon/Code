import { microcompactBoundaryPayloadSchema, type SessionEvent } from "@lcode/contracts";
import { mergeContextTrend, type ConversationDelta } from "@lcode/shared/lcode-protocol-v4";
import type { ProductProjectionState } from "./product-projection-state.js";
export function onMicrocompact(
  host: Pick<ProductProjectionState, "snapshot" | "currentTurnId" | "contextWindowState">,
  event: SessionEvent,
): ConversationDelta[] {
  const parsed = microcompactBoundaryPayloadSchema.safeParse(event.payload);
  if (
    !parsed.success ||
    String(event.sessionId) !== host.snapshot.sessionId ||
    (host.currentTurnId && event.turnId && String(event.turnId) !== host.currentTurnId)
  )
    return [];
  if (
    host.contextWindowState.trendRewoundTurnId &&
    String(event.turnId) === host.contextWindowState.trendRewoundTurnId
  )
    return [];
  const p = parsed.data;
  return [
    {
      op: "state.updated",
      patch: {
        usage: {
          ...host.snapshot.usage,
          contextTrend: mergeContextTrend(host.snapshot.usage.contextTrend, [
            {
              id: `micro:${event.id}`,
              timestamp: event.timestamp.getTime(),
              kind: "compact",
              compressionMethod: "tool-results",
              tokenSource: "estimate",
              usedTokens: p.postMicrocompactTokenCount,
              tokensBefore: p.preMicrocompactTokenCount,
              maxTokens: null,
              ...(event.turnId ? { turnId: String(event.turnId) } : {}),
            },
          ]),
        },
      },
    },
  ];
}
