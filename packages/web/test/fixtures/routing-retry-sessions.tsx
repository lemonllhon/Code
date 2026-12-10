import { useEffect, useState } from "react";
import {
  conversationSnapshotSchema,
  conversationTopicFrameSchema,
  type AssistantTextRow,
  type ConversationSnapshot,
  type ConversationTopicFrame,
  type TopicFrameDeliveryKind,
} from "@lcode/shared/lcode-protocol-v4";
import {
  SessionDataLayer,
  type SessionLease,
} from "@/features/conversation/transport/sessionDataLayer.js";
import { useConversationProjection } from "@/features/conversation/timeline/useConversationProjection.js";
import type { ConversationTransport } from "@/features/conversation/transport/transport.js";
import { ConversationTimeline } from "@/features/conversation/timeline/ConversationTimeline.js";
import { SessionSubscriptionErrorPanel } from "@/features/conversation/timeline/SessionSubscriptionErrorPanel.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/features/preview/model/codePreviewSettings.js";
import { Button } from "@/components/ui/button.js";

const sessions = ["parent", "independent", "child"];
const snapshots = new Map<string, ConversationSnapshot>();
const subscriptions = new Map<string, string>();
const listeners = new Set<
  (frame: ConversationTopicFrame, context: { deliveryKind: TopicFrameDeliveryKind }) => void
>();
let nextSubscription = 0;
for (const [index, sessionId] of sessions.entries()) {
  snapshots.set(
    sessionId,
    conversationSnapshotSchema.parse({
      protocolVersion: 1,
      sessionId,
      logEpoch: "epoch",
      seq: 1,
      revision: 1,
      control: {
        phase: "running",
        sessionEnded: false,
        canStop: true,
        stopState: "stoppable",
        stopTargetKind: "assistant",
        activeWorks: [],
        lastError: null,
        apiRetry: {
          attempt: 5 + index * 2,
          maxAttempts: 11,
          nextRetryAt: 1000,
          reasonCode: "fault.network.unreachable",
        },
      },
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
      rows: {
        totalCount: 2,
        firstRowId: 1,
        window: [
          {
            kind: "turnHeader",
            rowId: 1,
            turnId: `turn-${sessionId}`,
            origin: "userInput",
            state: "running",
            startedAt: 1,
            createdAt: 1,
            createdAtSeq: 1,
          },
          {
            kind: "userInput",
            rowId: 2,
            turnId: `turn-${sessionId}`,
            origin: "realUser",
            text: sessionId,
            createdAt: 1,
            createdAtSeq: 1,
          },
        ],
      },
      queue: { items: [], autoDrain: true },
      pendingCommands: [],
      pendingInteractions: [],
      backgroundWorks: [],
      goal: null,
      plan: null,
    }),
  );
}
function emit(subscriptionId: string, initial: boolean, append?: string, gap = false) {
  const topic = subscriptions.get(subscriptionId)!;
  const current = snapshots.get(topic.slice("conversation/".length))!;
  const frame = conversationTopicFrameSchema.parse({
    topic,
    subscriptionId,
    fromSeq: gap ? current.seq + 1 : append === undefined ? 0 : current.seq - 1,
    toSeq: gap ? current.seq + 2 : current.seq,
    sentAt: Date.now(),
    payload: gap
      ? { kind: "deltas", deltas: [] }
      : append === undefined
        ? { kind: "snapshot", snapshot: current }
        : { kind: "deltas", deltas: [{ op: "row.delta", rowId: 3, path: "text", append }] },
  });
  for (const listener of listeners)
    listener(frame, { deliveryKind: initial ? "initial" : "online" });
}
const transport = {
  async subscribe({ topic }: { topic: string }) {
    const subscriptionId = `sub-${++nextSubscription}`;
    subscriptions.set(subscriptionId, topic);
    return { ack: { subscriptionId, mode: "snapshot", logEpoch: "epoch" } };
  },
  activate: (id: string) => emit(id, true),
  async resync() {
    throw new Error("fault.history.incompleteProjection");
  },
  async unsubscribe(id: string) {
    subscriptions.delete(id);
  },
  onFrame(listener: typeof listeners extends Set<infer T> ? T : never) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  onAssemblyFault: () => () => {},
  onRuntimeRestart: () => () => {},
  plans: async () => ({ plans: [], atSeq: 1, atLogEpoch: "epoch" }),
} as unknown as ConversationTransport;
const layer = new SessionDataLayer({ transport });
const rowContext = {
  workspacePath: "/fixture",
  theme: "system" as const,
  codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
};

export function RoutingRetrySessionsFixture() {
  const [leases, setLeases] = useState<SessionLease[]>([]);
  const [selected, setSelected] = useState("parent");
  useEffect(() => {
    const active = sessions.map((id) => layer.acquire(id));
    setLeases(active);
    return () => {
      active.forEach((lease) => lease.release());
      layer.dispose();
    };
  }, []);
  const lease = leases.find((entry) => entry.sessionId === selected) ?? null;
  const { snapshot, status, lastError } = useConversationProjection(lease);
  Object.assign(globalThis, {
    __retrySessions: {
      reportGap(sessionId: string) {
        for (const [id, topic] of subscriptions)
          if (topic === `conversation/${sessionId}`) emit(id, false, undefined, true);
      },
      update(sessionId: string, attempt: number | null, reasonCode = "fault.network.unreachable") {
        const previous = snapshots.get(sessionId)!;
        snapshots.set(sessionId, {
          ...previous,
          seq: previous.seq + 1,
          revision: previous.revision + 1,
          control: {
            ...previous.control,
            apiRetry:
              attempt === null
                ? null
                : {
                    attempt,
                    maxAttempts: 11,
                    nextRetryAt: 1000,
                    reasonCode,
                  },
          },
        });
        for (const [id, topic] of subscriptions)
          if (topic === `conversation/${sessionId}`) emit(id, false);
      },
      recoverOutput(sessionId: string) {
        const previous = snapshots.get(sessionId)!;
        const row: AssistantTextRow = {
          kind: "assistantText",
          rowId: 3,
          turnId: `turn-${sessionId}`,
          createdAt: 2,
          createdAtSeq: 2,
          state: "streaming",
          text: `Recovered ${sessionId} output`,
        };
        snapshots.set(sessionId, {
          ...previous,
          logEpoch: "recovered",
          seq: 2,
          revision: 2,
          control: { ...previous.control, apiRetry: null },
          rows: { ...previous.rows, window: [...previous.rows.window, row], totalCount: 3 },
        });
        for (const [id, topic] of subscriptions)
          if (topic === `conversation/${sessionId}`) emit(id, false);
      },
      appendOutput(sessionId: string, append: string) {
        const previous = snapshots.get(sessionId)!;
        snapshots.set(sessionId, {
          ...previous,
          seq: previous.seq + 1,
          revision: previous.revision + 1,
          rows: {
            ...previous.rows,
            window: previous.rows.window.map((row) =>
              row.kind === "assistantText" ? { ...row, text: row.text + append } : row,
            ),
          },
        });
        for (const [id, topic] of subscriptions)
          if (topic === `conversation/${sessionId}`) emit(id, false, append);
      },
      subscriptions: () => nextSubscription,
    },
  });
  return (
    <main className="@container/conversation flex h-dvh min-w-0 flex-col text-ui-base">
      <nav className="flex flex-wrap gap-2 p-3">
        {sessions.map((id) => (
          <Button key={id} data-testid={`view-${id}`} onClick={() => setSelected(id)}>
            {id}
          </Button>
        ))}
      </nav>
      <output data-testid="view-session">{snapshot?.sessionId ?? "loading"}</output>
      {status === "error" ? (
        <SessionSubscriptionErrorPanel
          error={lastError ?? "Fixture subscription error"}
          sessionId={selected}
          workspacePath={rowContext.workspacePath}
          onReconnect={() => {}}
        />
      ) : snapshot ? (
        <ConversationTimeline
          key={selected}
          rows={snapshot.rows.window}
          totalCount={snapshot.rows.totalCount}
          sessionKey={selected}
          rowContext={rowContext}
          sessionPhase={snapshot.control.phase}
          apiRetry={snapshot.control.apiRetry}
          canLoadOlder={false}
        />
      ) : null}
    </main>
  );
}
