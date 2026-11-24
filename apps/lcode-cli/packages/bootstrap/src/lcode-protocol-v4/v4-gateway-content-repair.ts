import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import type { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { hydratePublisher } from "./v4-gateway-hydration.js";
import type { V4GatewayState } from "./v4-gateway-state.js";

type ContentRepairState = Parameters<typeof hydratePublisher>[0] &
  Pick<V4GatewayState, "detachedTerminalAt">;

export function observeDetachedContentRepair(
  gateway: ContentRepairState,
  sessionId: string,
  event: SessionEvent,
  publisher: ConversationTopicPublisher,
  droppedContent: boolean,
): void {
  if (!gateway.detachedLiveSessions.has(sessionId) || !gateway.host.loadPersistedEvents) return;
  const turnId = event.turnId && String(event.turnId);
  const repair = gateway.detachedContentRepairs.get(sessionId);
  const terminal =
    event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError;
  if (terminal) {
    // 迟到的旧轮终态不能把新轮当作已完成的历史重建。
    if (repair && !repair.terminal) {
      if (repair.turnId !== turnId) return;
      repair.terminal = true;
    }
    if (gateway.hydratedSessions.has(sessionId)) {
      gateway.detachedContentRepairs.delete(sessionId);
      return;
    }
  } else {
    if (!droppedContent || !turnId || repair || gateway.detachedTerminalAt.has(sessionId)) return;
    gateway.detachedContentRepairs.set(sessionId, {
      turnId,
      firstDroppedEventId: String(event.id),
      terminal: false,
    });
  }

  if (!publisher.hasSubscribers()) return;
  const previousRead = gateway.hydrationInFlight.get(sessionId);
  // 终态可能早于活读收口。等旧读完成后再看脏标记，让同一发布器读到已提交的终态事实。
  void Promise.resolve()
    .then(async () => {
      if (terminal) await previousRead?.catch(() => undefined);
      if (
        gateway.disposed ||
        gateway.publishers.get(sessionId) !== publisher ||
        gateway.hydratedSessions.has(sessionId) ||
        !publisher.hasSubscribers()
      )
        return;
      await hydratePublisher(gateway, sessionId);
    })
    .catch((error: unknown) => {
      if (!gateway.disposed && gateway.publishers.get(sessionId) === publisher) {
        gateway.host.onError?.("v4.detachedContentRepair", error, {
          traceId: event.traceId,
          sessionId,
          turnId,
          terminal,
        });
      }
    });
}
