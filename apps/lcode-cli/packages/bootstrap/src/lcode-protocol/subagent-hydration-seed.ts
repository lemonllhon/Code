import type {
  BackgroundTaskInfo,
  MessageWithParts,
  SessionId,
  SessionInfo,
  SessionProjection,
} from "@lcode/contracts";
import type { LCodeSessionRunningSubagent } from "@lcode/shared";
import type {
  LCodeProtocolAgentServerContext,
  LCodeProtocolSessionRecord,
} from "./server-types.js";
import { collectCandidates, type SubagentCandidate } from "./subagent-session-candidates.js";
import { projectSessionSubagents } from "./subagent-session-query.js";

export interface HydrationSubagentsSeed {
  revision: number;
  childSessionIds: string[];
  running: LCodeSessionRunningSubagent[];
}

function hasBackgroundTaskForCandidate(
  projection: SessionProjection | undefined,
  candidate: SubagentCandidate,
): BackgroundTaskInfo | undefined {
  return projection?.backgroundTasks.find(
    (task) =>
      task.taskKind === "subagent" &&
      (task.childSessionId === candidate.childSessionId ||
        task.toolCallId === candidate.part.callID ||
        task.taskId === candidate.agentId),
  );
}

/**
 * 为 V4 冷水合构造轻量 `subagentsSeed`（仅需 `revision / childSessionIds / running`）。
 *
 * 根因：过去冷订阅复用完整 `listSessionSubagents({ endedLimit: 1 })`，会对会话历史里所有
 * 已完成的 `subagent_child` 逐一执行 `store.messages()` 反序列化全部消息与 parts，
 * 只为计算随即被丢弃的 `ended` 摘要列表，拖慢长会话 `cliHydrateLoadMs`。
 * 修复依据：与 `projectSessionSubagents` 的 `runningStatus` 口径严格对齐——仅当异步后台子任务
 * （`runInBackground`）尚无 `backgroundTask`、无存活 `childProjection` 且无 `stoppedStatus` 时，
 * 才按需读取该子会话的持久消息确认其终态；其余已完成或已有实时投影的子会话零消息解码。
 */
export async function loadHydrationSubagentsSeed(options: {
  context: LCodeProtocolAgentServerContext;
  sessionId: string;
  parentSession?: SessionInfo | null;
  liveParent?: LCodeProtocolSessionRecord;
  messages: readonly MessageWithParts[];
  /** 尾窗冷加载时同步列出持久子会话表，确保更早历史已持久化的 subagent_child ID 不被遗漏。 */
  includePersistedChildListing?: boolean;
}): Promise<HydrationSubagentsSeed> {
  const { context, sessionId, liveParent, messages } = options;
  const store = context.deps.sessionStore;
  if (!store) {
    return {
      revision: liveParent?.stateRevision ?? 0,
      childSessionIds: [],
      running: [],
    };
  }
  const parentSession = options.parentSession ?? (await store.getSession(sessionId as SessionId));
  if (!parentSession) {
    return {
      revision: liveParent?.stateRevision ?? 0,
      childSessionIds: [],
      running: [],
    };
  }
  const parentEvents = liveParent
    ? await liveParent.eventStore.getEvents(parentSession.id).catch(() => [])
    : [];
  const candidates = collectCandidates(parentSession, messages, parentEvents);
  const revision = liveParent?.stateRevision ?? parentSession.time.updated;
  const listedChildIds = options.includePersistedChildListing
    ? (
        await store.listSessions({
          parentID: parentSession.id,
          taskTypes: ["subagent_child"],
          includeArchived: true,
        })
      )
        .filter(
          (child) => child.parentID === parentSession.id && child.taskType === "subagent_child",
        )
        .map((child) => String(child.id))
    : [];
  if (candidates.length === 0) {
    return { revision, childSessionIds: listedChildIds, running: [] };
  }
  const parentProjection = liveParent
    ? await liveParent.app.runtime.getProjection().catch(() => undefined)
    : undefined;

  const childEntries = await Promise.all(
    candidates.map(async (candidate) => {
      const childSessionId = candidate.childSessionId;
      const childSession = await store.getSession(childSessionId as SessionId);
      if (
        !childSession ||
        childSession.taskType !== "subagent_child" ||
        childSession.parentID !== parentSession.id
      ) {
        return null;
      }
      const liveChild = context.sessions.get(childSessionId);
      const childProjection = liveChild
        ? await liveChild.app.runtime.getProjection().catch(() => undefined)
        : undefined;
      const background = hasBackgroundTaskForCandidate(parentProjection, candidate);
      const needsChildOutcomeForRunning =
        candidate.runInBackground &&
        background === undefined &&
        childProjection === undefined &&
        candidate.stoppedStatus === undefined;
      const childMessages = needsChildOutcomeForRunning
        ? await store.messages({ sessionID: childSession.id })
        : [];
      return { childSessionId, childSession, childProjection, childMessages };
    }),
  );

  const persistedChildren = childEntries.filter(
    (entry): entry is NonNullable<typeof entry> => entry !== null,
  );
  if (persistedChildren.length === 0) {
    return { revision, childSessionIds: listedChildIds, running: [] };
  }

  const projection = projectSessionSubagents({
    revision,
    parentSession,
    messages,
    childSessionsById: new Map(
      persistedChildren.map((entry) => [entry.childSessionId, entry.childSession]),
    ),
    childMessagesById: new Map(
      persistedChildren.map((entry) => [entry.childSessionId, entry.childMessages]),
    ),
    childProjectionsById: new Map(
      persistedChildren.flatMap((entry) =>
        entry.childProjection ? [[entry.childSessionId, entry.childProjection]] : [],
      ),
    ),
    ...(parentProjection ? { parentProjection } : {}),
    ...(parentEvents.length > 0 ? { parentEvents } : {}),
  });

  const childSessionIds = [
    ...new Set([...listedChildIds, ...persistedChildren.map((entry) => entry.childSessionId)]),
  ];
  return {
    revision: projection.revision,
    childSessionIds,
    running: projection.running,
  };
}
