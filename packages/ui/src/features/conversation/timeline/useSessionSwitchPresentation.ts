import { useLayoutEffect, useMemo, useRef } from "react";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import { buildChatSessionScrollMemoryKey } from "@/features/conversation/model/chatSessionScrollMemory.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import {
  resolveSessionSwitchPresentation,
  type HeldSessionPresentation,
} from "./conversationTimelineIsolation.js";

/**
 * 原因：冷切等待首份快照期间直接清空时间线与状态面板，会闪出空白画布并让状态胶囊塌缩。
 * 修复依据：在同 workspaceKey / remoteSessionId / readOnly 且无订阅错误时原子保留上一已就绪
 * 展示组合（压暗 + inert），目标首帧抵达后同帧切换；Composer 始终绑定真实 sessionId / snapshot。
 */
export function useSessionSwitchPresentation<TGitSummary, TChangeSummary>(params: {
  sessionId: string | null;
  isDraft: boolean;
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceKey: string;
  remoteSessionId?: string | null;
  readOnly: boolean;
  paneId: string;
  notice: unknown;
  timelineSnapshot: ConversationSnapshot | null;
  timelineScrollMemoryKey: string | null;
  effectiveGitSummary: TGitSummary;
  gitDirtyFileCount?: number;
  gitWorktreeChangeSummary?: TChangeSummary;
  rowContext: ConversationRowRenderContext;
}) {
  const {
    sessionId,
    isDraft,
    workspacePath,
    workspaceIdentity,
    workspaceKey,
    remoteSessionId,
    readOnly,
    paneId,
    notice,
    timelineSnapshot,
    timelineScrollMemoryKey,
    effectiveGitSummary,
    gitDirtyFileCount,
    gitWorktreeChangeSummary,
    rowContext,
  } = params;
  const heldRef = useRef<HeldSessionPresentation<
    ConversationSnapshot,
    TGitSummary,
    TChangeSummary
  > | null>(null);
  const switchPresentation = resolveSessionSwitchPresentation({
    sessionId,
    workspaceKey,
    remoteSessionId,
    readOnly,
    liveSnapshot: timelineSnapshot,
    hasNotice: Boolean(notice),
    previousHeld: heldRef.current,
  });
  const isSwitchingSession = switchPresentation.isSwitching;
  const displaySessionId = switchPresentation.displaySessionId;
  const displayTimelineSnapshot = switchPresentation.displaySnapshot;
  const displayScrollMemoryKey = isSwitchingSession
    ? buildChatSessionScrollMemoryKey({
        workspacePath,
        workspaceIdentity,
        paneId,
        sessionId: displaySessionId,
        taskId: null,
      })
    : timelineScrollMemoryKey;
  const displayGitSummary = isSwitchingSession
    ? (effectiveGitSummary ?? switchPresentation.held?.gitSummary)
    : effectiveGitSummary;
  const displayGitDirtyFileCount = isSwitchingSession
    ? (gitDirtyFileCount ?? switchPresentation.held?.gitDirtyFileCount)
    : gitDirtyFileCount;
  const displayGitWorktreeChangeSummary = isSwitchingSession
    ? (gitWorktreeChangeSummary ?? switchPresentation.held?.gitWorktreeChangeSummary)
    : gitWorktreeChangeSummary;
  const displayRowContext = useMemo(
    () =>
      isSwitchingSession && displayTimelineSnapshot
        ? {
            ...rowContext,
            logEpoch: displayTimelineSnapshot.logEpoch,
            sessionActivity: displayTimelineSnapshot.control.activity,
          }
        : rowContext,
    [displayTimelineSnapshot, isSwitchingSession, rowContext],
  );
  useLayoutEffect(() => {
    if (!isDraft && !notice && timelineSnapshot !== null) {
      heldRef.current = {
        sessionId: timelineSnapshot.sessionId,
        workspaceKey,
        remoteSessionId,
        readOnly,
        snapshot: timelineSnapshot,
        gitSummary: effectiveGitSummary,
        gitDirtyFileCount,
        gitWorktreeChangeSummary,
      };
      return;
    }
    if (isDraft || notice || !isSwitchingSession) heldRef.current = null;
  }, [
    effectiveGitSummary,
    gitDirtyFileCount,
    gitWorktreeChangeSummary,
    isDraft,
    isSwitchingSession,
    notice,
    readOnly,
    remoteSessionId,
    timelineSnapshot,
    workspaceKey,
  ]);
  return {
    isSwitchingSession,
    displaySessionId,
    displayTimelineSnapshot,
    displayScrollMemoryKey,
    displayGitSummary,
    displayGitDirtyFileCount,
    displayGitWorktreeChangeSummary,
    displayRowContext,
  };
}
