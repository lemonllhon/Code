import {
  ProviderEntryOrigins,
  isPresentedInput,
  projectIncomingMessageEntries,
} from "./provider-entry-origins.js";
import {
  projectMidConversationSystemEntries,
  moveLegacySystemRemindersAfterToolResultRun,
  isToolResultUserMessage,
  type ProjectedRuntimeMessageEntry,
} from "./provider-mid-conversation-system.js";
import type { ModelMessageContent, ModelMessageContentBlock } from "@lcode/contracts";
import type { ModelInputMessage, RuntimeMessageEntry } from "../../agent/message-history.js";
import {
  COMPACT_SUMMARY_HISTORY_HEADING,
  COMPACT_SUMMARY_HISTORY_NOTICE,
} from "../../compact/prompt.js";
import { createArchiveUsageProjection, renderUnavailableArchive } from "./archive-projection.js";
import { projectOversizedHistoricalWriteArguments } from "./tool-argument-offload.js";
import { HISTORICAL_SOURCE_AUTHORITY } from "../../context/source-authority.js";
import {
  cloneModelInputMessage,
  cloneModelMessageContent,
  countContextPrefixMessages,
  isKnownSystemReminderSource,
  isRuntimeAttachmentEntry,
} from "../../agent/message-history.js";
import {
  getSystemReminderDescriptor,
  isMidConversationSystemSource,
  wrapSystemReminderForSource,
  type SystemReminderSource,
} from "../../system-reminder/source.js";

export interface ProviderRequestMessageProjectionResult {
  messages: ModelInputMessage[];
  archiveUsageSignature?: string;
  /** 仅用于内部归属；runtime metadata 不会进入 `messages`。 */
  sourceEntries: Array<RuntimeMessageEntry | undefined>;
  diagnostics: {
    bubbledAttachmentEntryCount: number;
    latestRealUserMessageIndex?: number;
    strippedRuntimeMetaCount: number;
    cacheControlIndex?: number;
  };
}

// 相邻 user 合并是 Anthropic provider 的协议序列化责任；
// MCS/provider projection 保持 provider-neutral，避免影响 OpenAI-compatible 请求形态。
const ENABLE_MCS_ADJACENT_USER_MERGE = false;

// State changes must keep their causal position relative to older target continuations.
const NON_BUBBLING_ATTACHMENT_SOURCES: ReadonlySet<SystemReminderSource> = new Set([
  "goal_state_change",
]);

export function buildProviderRequestMessages(input: {
  entries: readonly RuntimeMessageEntry[];
  applyCacheControl?: boolean;
  archiveReadAvailable?: boolean;
  requestPrefixKey?: string;
  skipCacheWrite?: boolean;
  useMidConversationSystem?: boolean;
}): ProviderRequestMessageProjectionResult {
  const useMidConversationSystem = input.useMidConversationSystem !== false;
  const origins = new ProviderEntryOrigins();
  const hasHistoryAuthority = input.entries
    .slice(0, countContextPrefixMessages(input.entries))
    .some(
      (entry) =>
        entry.kind !== "attachment" &&
        entry.message.role === "system" &&
        typeof entry.message.content === "string" &&
        containsHistoryAuthorityLine(entry.message.content),
    );
  const incoming = projectIncomingMessageEntries(input.entries, origins);
  const reorderResult = reorderAttachmentLikeEntries(
    hasHistoryAuthority
      ? incoming.map((entry) => coalesceRecallAuthority(entry, origins))
      : incoming,
  );
  const midSystemProjection = useMidConversationSystem
    ? projectMidConversationSystemEntries(reorderResult.entries, origins)
    : { entries: reorderResult.entries };
  const projectedEntries = moveLegacySystemRemindersAfterToolResultRun(midSystemProjection.entries);
  // media-budget 在 provider-clean messages 上运行，必须在剥离 metadata 前记录
  // latest real user 的 projection 后索引，避免用户 literal system-reminder 被误当成 meta。
  const latestRealUserMessageIndex = findLatestRealUserEntryIndex(projectedEntries, origins);
  // 后续工具步骤的重复文本曾给旧助手正文补锚，破坏前缀并诱发模型照抄。
  const renderedMessages = projectOversizedHistoricalWriteArguments(
    projectedEntries.map((entry) =>
      renderProjectedEntryToModelMessage(entry, hasHistoryAuthority, input.archiveReadAvailable),
    ),
  ).messages;
  const mergeResult = ENABLE_MCS_ADJACENT_USER_MERGE
    ? mergeAdjacentUserMessages(renderedMessages)
    : skipAdjacentUserMessageMerge(renderedMessages);
  const messages = mergeResult.messages;
  const sourceEntries: Array<RuntimeMessageEntry | undefined> = [];
  const userContext = input.entries.find(
    (entry) => isRuntimeAttachmentEntry(entry) && entry.metadata.source === "context_prefix",
  );
  const archiveUsage = createArchiveUsageProjection(
    input.requestPrefixKey,
    userContext && isRuntimeAttachmentEntry(userContext) ? userContext.content : undefined,
  );
  for (const [projectedIndex, mergedIndex] of mergeResult.indexMap.entries()) {
    if (sourceEntries[mergedIndex] !== undefined) continue;
    const entry = projectedEntries[projectedIndex];
    if (entry) {
      const source = origins.representative(entry);
      sourceEntries[mergedIndex] = archiveUsage.sourceEntry(source, messages[mergedIndex]);
    }
  }
  const finalLatestRealUserMessageIndex =
    latestRealUserMessageIndex >= 0 ? (mergeResult.indexMap[latestRealUserMessageIndex] ?? -1) : -1;
  const cacheControlIndex =
    input.applyCacheControl === true
      ? finalizeLatestNonSystemMessageCacheControl(messages, {
          skipCacheWrite: input.skipCacheWrite === true,
        })
      : undefined;

  return {
    messages,
    sourceEntries,
    archiveUsageSignature: archiveUsage.currentSignature(),
    diagnostics: {
      bubbledAttachmentEntryCount: reorderResult.bubbledAttachmentEntryCount,
      // 新标记能证明“没有真实用户”；省略索引会让媒体预算按 user role 重新猜来源。
      ...(finalLatestRealUserMessageIndex >= 0 || input.entries.some(isPresentedInput)
        ? { latestRealUserMessageIndex: finalLatestRealUserMessageIndex }
        : {}),
      strippedRuntimeMetaCount: input.entries.filter((entry) => entry.metadata).length,
      ...(cacheControlIndex !== undefined ? { cacheControlIndex } : {}),
    },
  };
}

interface AttachmentReorderResult {
  entries: RuntimeMessageEntry[];
  bubbledAttachmentEntryCount: number;
}

function reorderAttachmentLikeEntries(
  entries: readonly RuntimeMessageEntry[],
): AttachmentReorderResult {
  const result: RuntimeMessageEntry[] = [];
  const pending: RuntimeMessageEntry[] = [];
  let bubbledAttachmentEntryCount = 0;

  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (isAttachmentLikeUserEntry(entry)) {
      pending.push(entry);
      continue;
    }

    if (
      (isPresentedInput(entry) ||
        (!isRuntimeAttachmentEntry(entry) && isBubbleStop(entry.message))) &&
      pending.length > 0
    ) {
      result.push(...pending);
      bubbledAttachmentEntryCount += pending.length;
      pending.length = 0;
    }
    result.push(entry);
  }

  if (pending.length > 0) {
    result.push(...pending);
    bubbledAttachmentEntryCount += pending.length;
  }

  result.reverse();
  return { entries: result, bubbledAttachmentEntryCount };
}

function isAttachmentLikeUserEntry(entry: RuntimeMessageEntry): boolean {
  if (isPresentedInput(entry)) return false;
  if (isRuntimeAttachmentEntry(entry)) {
    const source = entry.metadata.source;
    if (!isKnownSystemReminderSource(source)) return false;
    if (NON_BUBBLING_ATTACHMENT_SOURCES.has(source)) return false;
    const descriptor = getSystemReminderDescriptor(source);
    if (descriptor.channel === "history_continuity") return false;
    return (
      descriptor.isMeta &&
      descriptor.providerVisibility === "provider_visible" &&
      descriptor.channel !== "tool_result" &&
      descriptor.channel !== "real_user"
    );
  }

  if (entry.message.role !== "user") return false;
  if (isToolResultUserMessage(entry.message)) return false;
  const source = entry.metadata?.source;
  if (!source || source === "real_user") return false;
  if (source === "legacy_synthetic") return true;
  if (!isKnownSystemReminderSource(source)) return false;
  if (isMidConversationSystemSource(source)) return false;

  const descriptor = getSystemReminderDescriptor(source);
  if (descriptor.channel === "history_continuity") return false;
  return (
    descriptor.isMeta &&
    descriptor.providerVisibility === "provider_visible" &&
    descriptor.channel !== "tool_result" &&
    descriptor.channel !== "real_user"
  );
}

function isBubbleStop(message: ModelInputMessage): boolean {
  return (
    message.role === "system" ||
    message.role === "assistant" ||
    message.role === "tool" ||
    isToolResultUserMessage(message)
  );
}

function renderProjectedEntryToModelMessage(
  entry: ProjectedRuntimeMessageEntry,
  hasHistoryAuthority: boolean,
  archiveReadAvailable?: boolean,
): ModelInputMessage {
  if (isRuntimeAttachmentEntry(entry)) {
    const source = entry.metadata.source;
    if (!isKnownSystemReminderSource(source)) {
      throw new Error(`Attachment source ${source} is not a system reminder source`);
    }
    const message: ModelInputMessage = {
      role: "user",
      // incoming 载荷也可能含关闭标签；统一在 provider 包装时转义，canonical 原文不变。
      content: wrapSystemReminderForSource(source, entry.content),
    };
    if (entry.cacheControl) {
      message.cacheControl = { ...entry.cacheControl };
    }
    return message;
  }
  const message = cloneModelInputMessage(entry.message);
  if (
    archiveReadAvailable === false &&
    entry.archivedToolResultHash &&
    typeof message.content === "string"
  )
    message.content = renderUnavailableArchive(message.content);
  // 按 hydration/commit 的可信来源标记处理，不匹配用户正文；每次派生，不能回写 canonical history。
  if (entry.metadata?.compactProvenance === "summary" && !entry.metadata.nativeWindow) {
    const notice = hasHistoryAuthority
      ? COMPACT_SUMMARY_HISTORY_HEADING
      : COMPACT_SUMMARY_HISTORY_NOTICE;
    message.content =
      typeof message.content === "string"
        ? `${notice}\n\n${message.content}`
        : [{ type: "text", text: notice }, ...message.content];
  }
  // 原生密文不可由本地 tokenizer 精确计量；估算保留非零体积，随后由同请求 usage 校准。
  if (entry.metadata?.nativeWindow)
    message.opaqueContextTokens = Math.ceil(entry.metadata.nativeWindow.payload.length / 3);
  return message;
}

function coalesceRecallAuthority(
  entry: RuntimeMessageEntry,
  origins: ProviderEntryOrigins,
): RuntimeMessageEntry {
  if (
    entry.kind !== "attachment" ||
    (entry.metadata.source !== "memory_recall" && entry.metadata.source !== "session_recall")
  )
    return entry;
  const { content } = entry;
  // 两个召回生产者把规则附在三行固定介绍之后。只处理该行，保留原文引用。
  const header = content.split("\n", 4);
  if (header[3] !== HISTORICAL_SOURCE_AUTHORITY) return entry;
  const intro = header.slice(0, 3).join("\n");
  const projected = {
    ...entry,
    content: intro + content.slice(intro.length + 1 + HISTORICAL_SOURCE_AUTHORITY.length),
  };
  origins.set(projected, [entry]);
  return projected;
}

function containsHistoryAuthorityLine(content: string): boolean {
  const start = content.indexOf(HISTORICAL_SOURCE_AUTHORITY);
  if (start < 0 || (start > 0 && content[start - 1] !== "\n")) return false;
  const after = start + HISTORICAL_SOURCE_AUTHORITY.length;
  return after === content.length || content[after] === "\n";
}

interface MessageMergeResult {
  messages: ModelInputMessage[];
  indexMap: number[];
}

function mergeAdjacentUserMessages(messages: readonly ModelInputMessage[]): MessageMergeResult {
  const merged: ModelInputMessage[] = [];
  const indexMap: number[] = [];

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    const previous = merged.at(-1);
    if (previous && canMergeAdjacentUserMessages(previous, message)) {
      const mergedIndex = merged.length - 1;
      merged[mergedIndex] = mergeUserMessages(previous, message);
      indexMap[index] = mergedIndex;
      continue;
    }

    indexMap[index] = merged.length;
    merged.push(message);
  }

  return { messages: merged, indexMap };
}

function skipAdjacentUserMessageMerge(messages: readonly ModelInputMessage[]): MessageMergeResult {
  return { messages: [...messages], indexMap: messages.map((_, index) => index) };
}

function canMergeAdjacentUserMessages(
  previous: ModelInputMessage,
  next: ModelInputMessage,
): boolean {
  if (previous.role !== "user" || next.role !== "user") return false;
  return !isToolResultUserMessage(previous) && !isToolResultUserMessage(next);
}

function mergeUserMessages(
  previous: ModelInputMessage,
  next: ModelInputMessage,
): ModelInputMessage {
  const merged: ModelInputMessage = {
    role: "user",
    content: mergeUserContent(previous.content, next.content),
  };
  const cacheControl = next.cacheControl ?? previous.cacheControl;
  if (cacheControl) merged.cacheControl = { ...cacheControl };
  return merged;
}

function mergeUserContent(
  previous: ModelMessageContent,
  next: ModelMessageContent,
): ModelMessageContentBlock[] {
  const previousBlocks = modelContentToMergeBlocks(previous);
  const nextBlocks = modelContentToMergeBlocks(next);
  const previousLast = previousBlocks.at(-1);
  const nextFirst = nextBlocks[0];

  if (previousLast?.type === "text" && nextFirst?.type === "text") {
    previousBlocks[previousBlocks.length - 1] = {
      ...previousLast,
      text: `${previousLast.text}\n`,
    };
  }

  return [...previousBlocks, ...nextBlocks];
}

function modelContentToMergeBlocks(content: ModelMessageContent): ModelMessageContentBlock[] {
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  return cloneModelMessageContent(content) as ModelMessageContentBlock[];
}

function findLatestRealUserEntryIndex(
  entries: readonly ProjectedRuntimeMessageEntry[],
  origins: ProviderEntryOrigins,
): number {
  return entries.findLastIndex((entry) => origins.hasRealUser(entry));
}

function finalizeLatestNonSystemMessageCacheControl(
  messages: ModelInputMessage[],
  options: { skipCacheWrite?: boolean } = {},
): number | undefined {
  clearNonSystemMessageCacheControl(messages);

  const latestIndex = findPreviousNonSystemMessageIndex(messages, messages.length - 1);
  if (latestIndex === undefined) return undefined;

  // 但不作为 cache write breakpoint，marker 应前移到 compact prompt 前的真实上下文。
  const cacheControlIndex =
    options.skipCacheWrite === true
      ? findPreviousNonSystemMessageIndex(messages, latestIndex - 1)
      : latestIndex;
  if (cacheControlIndex === undefined) return undefined;

  const message = messages[cacheControlIndex]!;
  messages[cacheControlIndex] = {
    ...message,
    cacheControl: { type: "ephemeral" },
  };
  return cacheControlIndex;
}

function findPreviousNonSystemMessageIndex(
  messages: readonly ModelInputMessage[],
  startIndex: number,
): number | undefined {
  for (let index = Math.min(startIndex, messages.length - 1); index >= 0; index--)
    if (messages[index]?.role !== "system") return index;
  return undefined;
}

function clearNonSystemMessageCacheControl(messages: ModelInputMessage[]): void {
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === "system" || !message.cacheControl) continue;
    const { cacheControl: _cacheControl, ...messageWithoutCacheControl } = message;
    messages[index] = messageWithoutCacheControl;
  }
}
