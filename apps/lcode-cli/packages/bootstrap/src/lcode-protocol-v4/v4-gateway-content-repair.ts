import { SessionEventType, type ModelCompletePayload, type SessionEvent } from "@lcode/contracts";
import type { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { hydratePublisher } from "./v4-gateway-hydration.js";

export function isExecutionModelComplete(event: SessionEvent): boolean {
  if (event.type !== SessionEventType.ModelComplete) return false;
  const source = (event.payload as ModelCompletePayload).querySource;
  return source === "main_turn" || source === "subagent" || source === "workflow_child";
}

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
    const original = state?.recentRawEventsById.get(String(event.id));
    // 同批 drain 会先推进原始水位，序号更晚的终态此时尚未归约，不能压掉本条的修复。
    if (state) {
      for (const raw of state.recentRawEventsById.values()) {
        if (
          raw.turnId === event.turnId &&
          raw.sequenceNumber <= state.sourceEventSeq &&
          (!original ||
            original.sequenceNumber <= 0 ||
            raw.sequenceNumber < original.sequenceNumber) &&
          (raw.type === SessionEventType.TurnComplete || raw.type === SessionEventType.TurnError)
        )
          return;
      }
    }
    repair = {
      turnId,
      firstDroppedEventId: String(event.id),
      completedSteps: 0,
      nextReadStep: 1,
      terminal: false,
    };
    gateway.contentRepairs.set(sessionId, repair);
  } else {
    if (!repair || repair.turnId !== turnId || repair.terminal) return;
    if (terminal) {
      repair.terminal = true;
    } else {
      if (!isExecutionModelComplete(event)) return;
      repair.completedSteps++;
      if (repair.completedSteps < repair.nextReadStep) return;
      // 开轮可能在更晚的模型步骤才可重放。按步骤倍增补读间隔，长轮次也不会逐步重读历史。
      repair.nextReadStep *= 2;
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
