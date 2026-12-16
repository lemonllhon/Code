import type { MessageWithParts, SessionInfo, SessionTranscriptWindow } from "@lcode/contracts";
import { isActiveCompactionBoundaryPart } from "../agent/compact-session.js";

/**
 * window缺早期前缀不等于缺当前turn。只消费能证明属于活动分支的连续后缀，
 * 不把范围外的target/kept缺席误判为整个历史失效，也不猜缺失cut的顺序。
 */
export function activeReviewWindowMessages(
  window: SessionTranscriptWindow,
  session: SessionInfo,
  boundaryMessageId: string,
  projection: "latest-turn" | "before-command" | "active-branch" = "latest-turn",
): MessageWithParts[] | undefined {
  if (
    !window.boundaryFound ||
    window.throughMessageID !== boundaryMessageId ||
    window.truncated ||
    typeof window.prefixTruncated !== "boolean" ||
    window.messages.at(-1)?.info.id !== boundaryMessageId
  )
    return undefined;
  const { messages } = window;
  const revert = session.revert;
  let active = messages;
  if (revert) {
    const hasBranch = Boolean(
      revert.targetMessageID ||
      revert.createdMessageID ||
      revert.branchCutAfterMessageID ||
      revert.keptMessageIDs,
    );
    if (hasBranch && !revert.targetMessageID) return undefined;
    if (revert.targetMessageID) {
      if (revert.branchCutAfterMessageID) {
        const cut = messages.findIndex(
          (message) => message.info.id === revert.branchCutAfterMessageID,
        );
        // 原因：长会话cut会落在窗口前缀之外。仅接受同一存储快照的同cut/同代证明，
        // 缺失或不匹配时仍关闭，不能凭ID/时间或“窗口里没有cut”放开废弃分支。
        if (cut < 0) {
          const proof = window.branchCutBeforeWindow;
          if (
            !window.prefixTruncated ||
            proof?.messageID !== revert.branchCutAfterMessageID ||
            proof.branchGeneration !== revert.branchGeneration
          )
            return undefined;
        } else {
          if (window.branchCutBeforeWindow) return undefined;
          active = messages.slice(cut + 1);
          // 手动整理需要回退明确保留的原文；cut 之前未被保留的消息仍属于废弃分支。
          if (projection === "before-command" && revert.keptMessageIDs) {
            const kept = new Set(revert.keptMessageIDs);
            active = [
              ...messages.slice(0, cut).filter((message) => kept.has(message.info.id)),
              ...active,
            ];
          }
        }
      } else if (revert.createdMessageID) {
        const created = messages.findIndex(
          (message) => message.info.id === revert.createdMessageID,
        );
        if (created < 0) return undefined;
        active = messages.slice(created);
      } else {
        const kept = new Set<string>(revert.keptMessageIDs ?? []);
        if (!kept.has(boundaryMessageId)) return undefined;
        // 仅当目标尾部连续且每条明确在kept中才可使用，不能拼接不相邻片段伪造完整turn。
        let start = messages.length;
        while (start > 0 && kept.has(messages[start - 1]!.info.id)) start -= 1;
        active = messages.slice(start);
      }
    }
  }
  if (active.at(-1)?.info.id !== boundaryMessageId) return undefined;
  // 命令审阅原始会话，压缩标记留给轮次过滤器切断派生续写；后台仍只看最近活动后缀。
  if (projection === "before-command") return active;
  // 原因：长用户轮次在轮内发生自动压缩时，原始起始 user 消息仍在 compact 边界前；
  // 修复依据：active-branch 仅剔除派生压缩摘要，不按 compactIndex 切掉同轮真实用户起点。
  if (projection === "active-branch") return active.filter((message) => !isDerivedSummary(message));
  const compactIndex = active.findLastIndex((message) =>
    message.parts.some(isActiveCompactionBoundaryPart),
  );
  // compact summary是派生文本。窗口不补齐preserved prefix；必须等summary之后新的真实用户turn。
  if (compactIndex >= 0) active = active.slice(compactIndex + 1);
  return active.filter((message) => !isDerivedSummary(message));
}

export function isDerivedSummary(message: MessageWithParts): boolean {
  if (message.info.semantics?.kind === "compact_summary") return true;
  if (message.parts.some((part) => part.type === "compaction")) return true;
  return message.info.role === "assistant"
    ? message.info.summary === true
    : message.info.summary !== undefined;
}
