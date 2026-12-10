import type { TokenUsageStatusBarSettings } from "@lcode/shared";
import type { ConversationSnapshot, SessionUsageState } from "@lcode/shared/lcode-protocol-v4";
import { readSessionTokenTotal, type ChildSessionUsage } from "./sessionTokenStats.js";

/** 草稿即使已有预热快照也没有会话用量；不能用 0 Token 或分页空窗隐藏真实的首轮请求。 */
export function hasStatusBarConversation(
  snapshot: ConversationSnapshot | null | undefined,
  draftMode: boolean,
): boolean {
  return !draftMode && Boolean(snapshot && snapshot.control.phase !== "draft");
}

/**
 * 根因：打开已有会话时，Portal 容器 ref 首次回调与 snapshot.usage 到达均晚于首帧渲染，
 * 带 empty:hidden 的状态栏插槽先以 0px 渲染再撑出约 26px，把输入框与消息尾端向上顶动。
 * 修复依据：仅在已有会话且开启常驻指标（session/context）时预留单行槽高；草稿或停用状态栏仍零占位。
 */
export function shouldReserveTokenUsageStatusBarSlot(
  preferences: TokenUsageStatusBarSettings,
  draftMode: boolean,
  sessionId: string | null | undefined,
  snapshot?: ConversationSnapshot | null,
): boolean {
  if (draftMode || !sessionId || !preferences.enabled) return false;
  if (snapshot && !hasStatusBarConversation(snapshot, draftMode)) return false;
  return preferences.session || preferences.context;
}

export function readStatusBarTotals(
  usage: SessionUsageState["cumulative"] | undefined,
  children: ChildSessionUsage | undefined,
  contextUsed = 0,
) {
  const own = readSessionTokenTotal(usage ?? null, contextUsed);
  const childTotal = (children?.inputTokens ?? 0) + (children?.outputTokens ?? 0);
  const knownTotal = (own ?? 0) + childTotal;
  return {
    own,
    children: childTotal,
    total: own === null && childTotal === 0 ? null : knownTotal,
    partial: own === null || (children?.unknownCount ?? 0) > 0,
  };
}

export function readStatusBarRequest(snapshot: ConversationSnapshot | null | undefined) {
  const output = snapshot?.usage.modelOutput;
  const request = output?.lastRequest;
  if (!request || output?.turnId !== snapshot?.rows.window.at(-1)?.turnId) return null;
  return Number.isFinite(request.outputTokens) &&
    request.outputTokens > 0 &&
    Number.isFinite(request.durationMs) &&
    request.durationMs > 0
    ? request
    : null;
}

export function readComposerTaskUsage(
  contextWindow: SessionUsageState["contextWindow"] | undefined,
) {
  if (!contextWindow) return null;
  return {
    used: contextWindow.usedTokens,
    size: contextWindow.maxTokens,
    ...(contextWindow.cache ? { cache: contextWindow.cache } : {}),
    ...(contextWindow.breakdown ? { breakdown: contextWindow.breakdown } : {}),
  };
}
