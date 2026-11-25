import { SessionEventType, type ModelCompletePayload, type SessionEvent } from "@lcode/contracts";
import type { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { hydratePublisher } from "./v4-gateway-hydration.js";

export function observeContentRepair(
  gateway: Parameters<typeof hydratePublisher>[0],
  sessionId: string,
  event: SessionEvent,
  publisher: ConversationTopicPublisher,
  droppedContent: boolean,
): void {
  if (!gateway.host.loadPersistedEvents || !event.turnId) return;
  const turnId = String(event.turnId);
  let repair = gateway.contentRepairs.get(sessionId);
  const terminal =
    event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError;
  if (droppedContent && (!repair || repair.terminal)) {
    if (repair?.turnId === turnId) return;
    const state = gateway.rawSequenceStates.get(sessionId);
    // 较早的终态或只读到的冷快照不能替代该轮的真实开轮/结束事实。
    if (state) {
      for (const raw of state.recentRawEventsById.values()) {
        if (
          raw.turnId === event.turnId &&
          raw.sequenceNumber <= state.sourceEventSeq &&
          (raw.type === SessionEventType.TurnComplete || raw.type === SessionEventType.TurnError)
        )
          return;
      }
    }
    repair = { turnId, firstDroppedEventId: String(event.id), stepRead: false, terminal: false };
    gateway.contentRepairs.set(sessionId, repair);
  } else {
    if (!repair || repair.turnId !== turnId || repair.terminal) return;
    if (terminal) {
      repair.terminal = true;
    } else {
      const source =
        event.type === SessionEventType.ModelComplete
          ? (event.payload as ModelCompletePayload).querySource
          : undefined;
      if (
        repair.stepRead ||
        (source !== "main_turn" && source !== "subagent" && source !== "workflow_child")
      )
        return;
      // 首次读回可能早于可重放的开轮。模型步骤完成后用同一个 owner 补读一次，
      // 让已提交的正文在工具执行期间就恢复，避免每个 token 重读或只能等终态。
      repair.stepRead = true;
    }
  }

  if (!publisher.hasSubscribers()) return;
  const previousRead = gateway.hydrationInFlight.get(sessionId);
  const scheduled = repair;
  void Promise.resolve()
    .then(async () => {
      await previousRead?.catch(() => undefined);
      if (
        gateway.disposed ||
        gateway.publishers.get(sessionId) !== publisher ||
        gateway.contentRepairs.get(sessionId) !== scheduled ||
        (!terminal && scheduled.terminal) ||
        publisher.getDroppedContentStreamEventCount() === 0 ||
        !publisher.hasSubscribers()
      )
        return;
      await hydratePublisher(gateway, sessionId);
    })
    .catch((error: unknown) => {
      if (!gateway.disposed && gateway.publishers.get(sessionId) === publisher) {
        gateway.host.onError?.("v4.contentRepair", error, {
          traceId: event.traceId,
          sessionId,
          turnId,
          terminal,
        });
      }
    });
}
