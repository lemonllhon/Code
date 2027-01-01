import {
  countContextPrefixMessages,
  isRuntimeAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import type { SystemReminderSource } from "../../system-reminder/source.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  filterTurnRecallOverlayEntries,
  isTurnRecallOverlayEntry,
  type RegularTurnLoopState,
} from "./turn-loop-state.js";
import {
  filterOutputTokenContinuationEntries,
  isOutputTokenContinuationEntry,
} from "./turn-output-token-continuation.js";

/**
 * 跨轮实时 KV-Cache 锚点保活允许延续的 turn-local overlay 来源。
 * 显式排除 git_context、turn_budget_wrapup 与 output_token_continuation 等单步/收口瞬态提示。
 */
const LIVE_PINNABLE_OVERLAY_SOURCES: ReadonlySet<string> = new Set<SystemReminderSource>([
  "memory_recall",
  "session_recall",
  "project_directory_rules",
  "read_budget_review",
]);

const CANONICAL_ALIGN_LOOKAHEAD = 4;

interface AnchoredLiveOverlay {
  anchor: RuntimeMessageEntry;
  entry: RuntimeMessageEntry;
}

interface LiveTurnOverlayLedger {
  branchGeneration: number;
  anchored: AnchoredLiveOverlay[];
}

// 进程内唯一所有者：仅随活体 AgentRuntime 存活并自动随 GC 回收，绝不进入 messageHistory 或持久化存储。
const liveOverlayLedgers = new WeakMap<AgentRuntimeInternal, LiveTurnOverlayLedger>();

export function isLivePinnableOverlayEntry(entry: RuntimeMessageEntry): boolean {
  return (
    isRuntimeAttachmentEntry(entry) &&
    !entry.turnOnly &&
    LIVE_PINNABLE_OVERLAY_SOURCES.has(entry.metadata.source)
  );
}

export function findLatestOverlayContent(
  entries: readonly RuntimeMessageEntry[],
  source: SystemReminderSource,
): string | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry && isRuntimeAttachmentEntry(entry) && entry.metadata.source === source) {
      return entry.content;
    }
  }
  return undefined;
}

export function hasLatestOverlayContent(
  entries: readonly RuntimeMessageEntry[],
  source: SystemReminderSource,
  content: string,
): boolean {
  return findLatestOverlayContent(entries, source) === content;
}

export function clearLiveTurnOverlays(runtime: AgentRuntimeInternal): void {
  liveOverlayLedgers.delete(runtime);
}

/**
 * 按来源精准驱逐跨轮保活的 overlay（如屏蔽记忆后清除旧 memory_recall 附件），
 * 同时保留其他无关来源（如 project_directory_rules）的 KV-Cache 锚点。
 */
export function evictLiveTurnOverlaySource(
  runtime: AgentRuntimeInternal,
  source: SystemReminderSource,
): void {
  const ledger = liveOverlayLedgers.get(runtime);
  if (!ledger) return;
  const remaining = ledger.anchored.filter(
    ({ entry }) => !(isRuntimeAttachmentEntry(entry) && entry.metadata.source === source),
  );
  if (remaining.length === ledger.anchored.length) return;
  if (remaining.length === 0) {
    liveOverlayLedgers.delete(runtime);
  } else {
    liveOverlayLedgers.set(runtime, { ...ledger, anchored: remaining });
  }
}

/**
 * 根因：Turn N 的 memory_recall / session_recall / project_directory_rules / read_budget_review
 * 仅存在于 turnRequestState.entries，Turn N+1 从 messageHistory 重建时被剥离，导致所有无状态前缀缓存
 * 供应商在 Turn N 起点发生消息位移与全量 KV-Cache 失效。
 * 修复依据：在轮次提交过模型回合后，把存活的可保活 overlay 绑定到当前 messageHistory 中紧邻前驱
 * canonical entry 的对象引用；不写入 messageHistory、持久化事件或压缩摘要。
 */
export function captureLiveTurnOverlays(
  runtime: AgentRuntimeInternal,
  state: Pick<RegularTurnLoopState, "historyRoundCount" | "turnRequestState"> | undefined,
): void {
  if (!state || state.historyRoundCount <= 0) return;
  if (state.turnRequestState.branchGeneration !== runtime.branchGeneration) return;
  if (!runtime.messageHistory?.borrowReadOnlyRuntimeEntries) return;

  const turnEntries = state.turnRequestState.entries;
  if (!turnEntries.some(isLivePinnableOverlayEntry)) {
    liveOverlayLedgers.delete(runtime);
    return;
  }

  const canonicalNow = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const turnCanonical = filterTurnRecallOverlayEntries(
    filterOutputTokenContinuationEntries(turnEntries),
  );
  const prefixTurn = countContextPrefixMessages(turnCanonical);
  const prefixNow = countContextPrefixMessages(canonicalNow);
  const alignedPrefix = prefixTurn === prefixNow;

  let turnCanonicalIndex = 0;
  let nowCursor = alignedPrefix ? 0 : prefixNow;
  let lastCanonicalAnchor: RuntimeMessageEntry | undefined;
  const anchored: AnchoredLiveOverlay[] = [];

  for (const entry of turnEntries) {
    if (isOutputTokenContinuationEntry(entry)) continue;
    if (isTurnRecallOverlayEntry(entry)) {
      if (isLivePinnableOverlayEntry(entry) && lastCanonicalAnchor !== undefined) {
        anchored.push({ anchor: lastCanonicalAnchor, entry });
      }
      continue;
    }

    const currentOrdinal = turnCanonicalIndex++;
    if (!alignedPrefix && currentOrdinal < prefixTurn) {
      lastCanonicalAnchor = undefined;
      continue;
    }

    const scanLimit = Math.min(canonicalNow.length, nowCursor + CANONICAL_ALIGN_LOOKAHEAD);
    let matchedIndex = -1;
    for (let cursor = nowCursor; cursor < scanLimit; cursor += 1) {
      if (sameCanonicalEntry(entry, canonicalNow[cursor]!)) {
        matchedIndex = cursor;
        break;
      }
    }
    if (matchedIndex >= 0) {
      lastCanonicalAnchor = canonicalNow[matchedIndex];
      nowCursor = matchedIndex + 1;
    } else {
      lastCanonicalAnchor = undefined;
    }
  }

  if (anchored.length > 0) {
    liveOverlayLedgers.set(runtime, {
      branchGeneration: runtime.branchGeneration,
      anchored,
    });
  } else {
    liveOverlayLedgers.delete(runtime);
  }
}

export function hydrateTurnRequestStateWithLiveOverlays(runtime: AgentRuntimeInternal): {
  entries: RuntimeMessageEntry[];
  carriedOverlayEntries?: ReadonlySet<RuntimeMessageEntry>;
} {
  const canonicalEntries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const ledger = liveOverlayLedgers.get(runtime);
  if (
    !ledger ||
    ledger.branchGeneration !== runtime.branchGeneration ||
    ledger.anchored.length === 0
  ) {
    if (ledger && ledger.branchGeneration !== runtime.branchGeneration) {
      liveOverlayLedgers.delete(runtime);
    }
    return { entries: [...canonicalEntries] };
  }

  const canonicalSet = new Set(canonicalEntries);
  const overlaysByAnchor = new Map<RuntimeMessageEntry, RuntimeMessageEntry[]>();
  const carriedOverlayEntries = new Set<RuntimeMessageEntry>();
  for (const { anchor, entry } of ledger.anchored) {
    if (!canonicalSet.has(anchor)) continue;
    const attached = overlaysByAnchor.get(anchor) ?? [];
    attached.push(entry);
    overlaysByAnchor.set(anchor, attached);
    carriedOverlayEntries.add(entry);
  }

  if (carriedOverlayEntries.size === 0) {
    liveOverlayLedgers.delete(runtime);
    return { entries: [...canonicalEntries] };
  }

  const hydrated: RuntimeMessageEntry[] = [];
  for (const canonical of canonicalEntries) {
    hydrated.push(canonical);
    const attached = overlaysByAnchor.get(canonical);
    if (attached) hydrated.push(...attached);
  }
  return { entries: hydrated, carriedOverlayEntries };
}

function sameCanonicalEntry(left: RuntimeMessageEntry, right: RuntimeMessageEntry): boolean {
  if (left === right) return true;
  if (left.kind === "attachment" || right.kind === "attachment") {
    return (
      left.kind === "attachment" &&
      right.kind === "attachment" &&
      left.metadata.source === right.metadata.source &&
      left.content === right.content
    );
  }
  if (
    left.message.role !== right.message.role ||
    left.message.toolCallId !== right.message.toolCallId ||
    left.message.toolName !== right.message.toolName ||
    left.message.isError !== right.message.isError ||
    left.archivedToolResultHash !== right.archivedToolResultHash ||
    left.metadata?.source !== right.metadata?.source
  ) {
    return false;
  }
  const leftCalls = left.message.toolCalls;
  const rightCalls = right.message.toolCalls;
  if ((leftCalls?.length ?? 0) !== (rightCalls?.length ?? 0)) return false;
  if (leftCalls && rightCalls) {
    for (let index = 0; index < leftCalls.length; index += 1) {
      if (
        leftCalls[index]?.id !== rightCalls[index]?.id ||
        leftCalls[index]?.name !== rightCalls[index]?.name
      ) {
        return false;
      }
    }
  }
  return sameMessageContent(left.message.content, right.message.content);
}

function sameMessageContent(
  left: RuntimeMessageEntry extends { message: { content: infer C } } ? C : unknown,
  right: RuntimeMessageEntry extends { message: { content: infer C } } ? C : unknown,
): boolean {
  if (left === right) return true;
  if (typeof left === "string" || typeof right === "string") return left === right;
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] as Record<string, unknown> | undefined;
    const b = right[index] as Record<string, unknown> | undefined;
    if (a === b) continue;
    if (!a || !b || a.type !== b.type) return false;
    if ("text" in a || "text" in b) {
      if (a.text !== b.text) return false;
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      return false;
    }
  }
  return true;
}
