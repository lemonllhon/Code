import {
  conversationSnapshotSchema,
  conversationTopic,
  encodeTopicWireFrames,
  type ConversationDelta,
  type ConversationRow,
  type ConversationTopicFrame,
  type ConversationTopicWireCandidate,
  type PlanState,
  type SessionControl,
} from "@lcode/shared/lcode-protocol-v4";

export const runningControl: SessionControl = {
  phase: "running",
  sessionEnded: false,
  canStop: true,
  stopState: "stoppable",
  stopTargetKind: "assistant",
  activeWorks: [{ kind: "primaryTurn", foregroundExecutionId: "exec-42", startedAt: 1 }],
  lastError: null,
  apiRetry: null,
};

export function progressFrames(
  publish: (wire: ConversationTopicWireCandidate) => void,
  sessionId: string,
  subscriptionId: string,
  maxPhysicalFrameBytes?: number,
) {
  const topic = conversationTopic(sessionId);
  let seq = 0;
  function send(payload: ConversationTopicFrame["payload"]) {
    const fromSeq = payload.kind === "snapshot" ? 0 : seq;
    seq += 1;
    const wires = encodeTopicWireFrames(
      { topic, subscriptionId, fromSeq, toSeq: seq, sentAt: seq, payload },
      {
        topic,
        subscriptionId,
        maxPhysicalFrameBytes,
        logicalFrameOrdinal: seq,
        logicalFrameId: "frame-" + seq,
        deliveryKind: payload.kind === "snapshot" ? "initial" : "online",
        measurePhysicalFrameBytes: (wire) => Buffer.byteLength(JSON.stringify(wire)),
      },
    );
    wires.forEach(publish);
    return wires;
  }

  return {
    snapshot(
      rows: ConversationRow[] = [],
      plan: PlanState | null = null,
      control = runningControl,
    ) {
      const snapshot = conversationSnapshotSchema.parse({
        protocolVersion: 1,
        sessionId,
        logEpoch: "epoch-1",
        seq: seq + 1,
        revision: seq + 1,
        control,
        availability: Object.fromEntries(
          [
            "fork",
            "compact",
            "switchModelConfig",
            "setFollowupMode",
            "queueEdit",
            "sendQueuedNow",
            "pauseGoal",
            "resumeGoal",
          ].map((key) => [key, { allowed: true }]),
        ),
        inputRouting: { mode: "enqueue" },
        config: { provider: "fixture", model: "fixture", thought: "", followupMode: "queue" },
        usage: {
          contextWindow: null,
          cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        },
        rows: { window: rows, totalCount: rows.length, firstRowId: rows[0]?.rowId ?? null },
        queue: { items: [], autoDrain: true },
        pendingInteractions: [],
        pendingCommands: [],
        backgroundWorks: [],
        goal: null,
        plan,
      });
      return send({ kind: "snapshot", snapshot });
    },
    deltas: (...deltas: ConversationDelta[]) => send({ kind: "deltas", deltas }),
  };
}
