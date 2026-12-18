import {
  activeSessionMessages,
  hydrateMessageHistoryFromSession,
  hydrateReadFileStateFromSession,
  type MessageId,
  type MessagePart,
  type MessageWithParts,
  type SessionId,
  type SessionStorePort,
  type TraceContext,
  type TurnId,
} from "../deps.js";
import { getLatestActiveSessionMessageId } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { rebuildContextPrefix } from "./context-refresh.js";
import { clearLiveTurnOverlays } from "./turn-live-overlay-cache.js";
import { mainTurnCacheHitAggregateFromMessages } from "./turn-model-step-usage.js";

export interface RewindPlanningMessagesLoad {
  messages: MessageWithParts[];
  /** 为 true 时仅预加载了 message 表头与 compaction parts；派生状态重建前需按需补齐活跃段完整 parts。 */
  tailHydratable: boolean;
}

/**
 * 根因：长会话（5k+ 消息 / 70MB+ parts）执行 editUserQuery / rewind 时，直接调用
 * sessionStore.messages() 会解码 compaction boundary 之前早已不再进入 provider context 的全部历史 part。
 * 修复依据：利用 SessionStorePort 既有的 messageInfos + readCompactionParts 轻读构建完整分支/边界规划，
 * 仅在落盘提交后的派生状态重建阶段，按 selectActiveSessionTranscript 精确需要再通过 messagesByIds 补齐活跃段 parts。
 */
export async function loadRewindPlanningMessages(
  sessionStore: SessionStorePort,
  sessionId: SessionId,
): Promise<RewindPlanningMessagesLoad> {
  if (
    !sessionStore.messageInfos ||
    !sessionStore.readCompactionParts ||
    !sessionStore.messagesByIds
  ) {
    return {
      messages: await sessionStore.messages({ sessionID: sessionId }),
      tailHydratable: false,
    };
  }
  const [infos, compactionParts] = await Promise.all([
    sessionStore.messageInfos({ sessionID: sessionId }),
    sessionStore.readCompactionParts({ sessionID: sessionId }),
  ]);
  const partsByMessageId = new Map<MessageId, MessagePart[]>();
  for (const part of compactionParts) {
    const existing = partsByMessageId.get(part.messageID);
    if (existing) existing.push(part);
    else partsByMessageId.set(part.messageID, [part]);
  }
  return {
    messages: infos.map((info) => ({
      info,
      parts: partsByMessageId.get(info.id) ?? [],
    })),
    tailHydratable: true,
  };
}

async function hydrateRewindDerivedMessages(input: {
  branchCutAfterMessageId: MessageId;
  keptMessageIds: MessageId[];
  persistedMessages: MessageWithParts[];
  sessionId: SessionId;
  sessionStore?: SessionStorePort;
  tailHydratable?: boolean;
  targetMessageId: MessageId;
}): Promise<MessageWithParts[]> {
  if (!input.tailHydratable || !input.sessionStore?.messagesByIds) {
    return input.persistedMessages;
  }
  const activeMetadata = activeSessionMessages(input.persistedMessages, {
    branchCutAfterMessageId: input.branchCutAfterMessageId,
    rewindKeptMessageIds: input.keptMessageIds,
    rewindTargetMessageId: input.targetMessageId,
  });
  const neededIds = Array.from(new Set(activeMetadata.map((message) => message.info.id)));
  if (neededIds.length === 0) {
    return input.persistedMessages;
  }
  const hydrated = await input.sessionStore.messagesByIds({
    sessionID: input.sessionId,
    messageIDs: neededIds,
  });
  const hydratedById = new Map<MessageId, MessageWithParts>(
    hydrated.map((message) => [message.info.id, message]),
  );
  return input.persistedMessages.map((message) => hydratedById.get(message.info.id) ?? message);
}

export async function rebuildConversationDerivedState(
  runtime: AgentRuntimeInternal,
  options: {
    branchCutAfterMessageId: MessageId;
    keptMessageIds: MessageId[];
    persistedMessages: MessageWithParts[];
    tailHydratable?: boolean;
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<void> {
  // 已撤回的输入不能继续支撑待采纳建议。只取本次被移出活动分支的人类输入。
  const keptIds = new Set(options.keptMessageIds);
  const removedCommands = options.persistedMessages.flatMap(({ info }) =>
    !keptIds.has(info.id) && info.role === "user" && info.anchor?.sourceCommandId
      ? [info.anchor.sourceCommandId]
      : [],
  );
  await runtime.contextSourcePort
    ?.withdrawDirectoryCorrections?.(runtime.sessionId, removedCommands)
    .catch(() =>
      runtime.logger?.warn("Could not withdraw directory correction evidence", {
        event: "runtime.rewind.withdraw_directory_corrections_failed",
        module: "core.runtime",
        sessionId: runtime.sessionId,
      }),
    );

  const branchOptions = {
    branchCutAfterMessageId: options.branchCutAfterMessageId,
    rewindKeptMessageIds: options.keptMessageIds,
    rewindTargetMessageId: options.targetMessageId,
  };
  const persistedMessages = await hydrateRewindDerivedMessages({
    ...options,
    sessionId: runtime.sessionId,
    sessionStore: runtime.sessionStore,
  });

  // branch 重建，避免 compact/microcompact/read cache 或 provider usage 泄漏旧分支。
  clearLiveTurnOverlays(runtime);
  runtime.messageHistory.reset();
  await hydrateMessageHistoryFromSession({
    artifactStore: runtime.artifactStore,
    history: runtime.messageHistory,
    messages: persistedMessages,
    ...branchOptions,
  });
  await hydrateReadFileStateFromSession({
    messages: persistedMessages,
    readFileState: runtime.readFileState,
    workspaceReadStates: runtime.workspaceReadStates,
    hasProjectRouting: Boolean(
      runtime.projectContextForTools ||
      runtime.inheritedProjectContext ||
      runtime.resumeProjectContext,
    ),
    workspaceIdentity: runtime.config.workspaceIdentity?.toString(),
    workingDirectory: runtime.workingDirectory,
    workspaceRoot: runtime.workspaceRoot,
    ...branchOptions,
  });
  rebuildContextPrefix(runtime);
  runtime.injectTargetStateIntoMessageHistory(
    await runtime.readSessionTargetForContext(options.traceContext),
  );

  const activeMessages = activeSessionMessages(persistedMessages, branchOptions);
  const timelineActiveMessages = activeSessionMessages(persistedMessages, {
    ...branchOptions,
    includeCompactPreservedSegment: false,
  });
  const latestAssistant = [...timelineActiveMessages]
    .reverse()
    .find((message) => message.info.role === "assistant");
  runtime.latestConversationMessageId = getLatestActiveSessionMessageId(timelineActiveMessages);
  runtime.latestAssistantMessageId = latestAssistant?.info.id;
  runtime.latestAssistantTurnId = latestAssistant?.info.anchor?.turnId as TurnId | undefined;
  runtime.lastAssistantCompletedAtMs =
    latestAssistant && "completed" in latestAssistant.info.time
      ? latestAssistant.info.time.completed
      : undefined;
  runtime.messageHistory.setCacheMiss();
  runtime.mainTurnCacheHitAggregate = mainTurnCacheHitAggregateFromMessages({
    activeMessages,
    persistedMessages,
  });
  runtime.turnNumber = activeMessages.filter(
    (message) => message.info.role === "user" && !message.info.summary,
  ).length;
  const hasActiveVisibleUserPrompt = activeMessages.some(
    (message) =>
      message.info.role === "user" &&
      !message.info.summary &&
      message.info.synthetic !== true &&
      message.info.visibility !== "model-only",
  );
  if (!hasActiveVisibleUserPrompt) {
    // 原因：首条消息被 editUserQuery/rewind 撤回后会话回到 0 条活跃可见用户消息，但旧布尔门禁仍锁死；
    // 修复依据：活跃分支无可见用户消息时重置标题尝试标记，允许重发的新首条消息重新触发 AI 标题概括。
    runtime.sessionTitleGenerationAttempted = false;
  }
  runtime.currentTurnFileChanges = new Map();
  runtime.autoCompactConsecutiveFailures = 0;
}
