// Session history hydration rebuilds entries through the existing MessageHistory owner.
import {
  CapabilityDiscoveryHintSchema,
  parseCompletedToolPartMetadata,
  selectActiveSessionTranscript,
  type MessagePart,
  type MessageWithParts,
  type ModelReasoningContentBlock,
  type MessageId,
  type ToolArtifactStorePort,
  type ToolPart,
} from "@lcode/contracts";
import { runtimeInputMetadata } from "./runtime-input-presentation.js";
import { compactMessageProvenance } from "./compact-provenance.js";
import { persistedTokenUsageBaseline } from "./message-history-usage.js";
import type { MessageHistory, ToolCallInput } from "./message-history.js";
import { createRuntimeAssistantEntry, createRuntimeToolResultEntry } from "./message-history.js";
import { parseReadFileStateMetadata } from "../tool/read-file-state-metadata.js";
import {
  filePartToContentBlock,
  hasPersistedToolMediaLayout,
  projectPersistedToolMediaContent,
} from "./file-part-hydration.js";
import { selectToolPartsForHistory } from "./tool-part-order.js";
import {
  syntheticSystemReminderAttachmentFromParts,
  userEntriesFromParts,
} from "./session-history-user-entries.js";

const INTERRUPTED_TOOL_RESULT = "[Tool execution was interrupted before resume]";

export interface SessionHistoryHydrationResult {
  appliedMessageCount: number;
  interruptedToolCount: number;
  messageCount: number;
  partCount: number;
}

export async function hydrateMessageHistoryFromSession(input: {
  activeMessages?: MessageWithParts[];
  artifactStore?: ToolArtifactStorePort;
  branchCutAfterMessageId?: MessageId;
  history: MessageHistory;
  messages: MessageWithParts[];
  rewindCreatedMessageId?: MessageId;
  rewindKeptMessageIds?: readonly MessageId[];
  rewindTargetMessageId?: MessageId;
}): Promise<SessionHistoryHydrationResult> {
  const activeMessages =
    input.activeMessages ??
    activeSessionMessages(input.messages, {
      branchCutAfterMessageId: input.branchCutAfterMessageId,
      rewindCreatedMessageId: input.rewindCreatedMessageId,
      rewindKeptMessageIds: input.rewindKeptMessageIds,
      rewindTargetMessageId: input.rewindTargetMessageId,
    });
  let appliedMessageCount = 0,
    interruptedToolCount = 0,
    partCount = 0;

  const provenance = compactMessageProvenance(activeMessages);
  const ranges: Array<{ start: number; end: number; kind: "summary" | "preserved_tail" }> = [];
  for (const message of activeMessages) {
    const start = input.history.borrowReadOnlyRuntimeEntries().length;
    try {
      const parts = dedupeParts(message.parts);
      partCount += parts.length;

      if (message.info.role === "user") {
        const sharedContextStatus =
          message.info.source === "shared_context" &&
          message.info.metadata &&
          typeof message.info.metadata === "object"
            ? (message.info.metadata as Record<string, unknown>).sharedContextStatus
            : undefined;
        if (
          message.info.source === "shared_context" &&
          sharedContextStatus !== undefined &&
          sharedContextStatus !== "attached"
        ) {
          // Share handover 的 pending/reserved context 只是本地候选，不能在用户首次
          // 发送前偷偷进入 provider history；attach 后由 runtime 显式注入一次。
          continue;
        }
        // session 持久化的是 raw synthetic notice，hydrate 阶段若提前包成
        // user <system-reminder>，后续 mid-conversation system projection 会失去 attachment source。
        const syntheticAttachment = syntheticSystemReminderAttachmentFromParts(parts);
        if (syntheticAttachment) {
          input.history.addAttachment(syntheticAttachment.source, syntheticAttachment.content);
          appliedMessageCount++;
          continue;
        }

        const entries = await userEntriesFromParts(parts, input.artifactStore);
        if (entries.length === 0) continue;
        const presentation = runtimeInputMetadata(
          (message.info.metadata as Record<string, unknown> | undefined)?.inputPresentation,
        );
        const nativeBoundary = parts.find(
          (part) => part.type === "compaction" && part.compactBoundary?.nativeWindow,
        );
        const nativeWindow =
          nativeBoundary?.type === "compaction"
            ? nativeBoundary.compactBoundary?.nativeWindow
            : undefined;
        input.history.addEntries(
          presentation || nativeWindow
            ? entries.map((entry) =>
                entry.kind === "attachment"
                  ? entry
                  : {
                      ...entry,
                      metadata: {
                        source: "legacy_synthetic",
                        ...presentation,
                        ...(nativeWindow ? { nativeWindow } : {}),
                      },
                    },
              )
            : entries,
        );
        appliedMessageCount++;
        continue;
      }

      const text = assistantTextFromParts(parts);
      const reasoning = assistantReasoningFromParts(parts);
      const toolParts = selectToolPartsForHistory(parts.filter(isToolPart));
      // live history 会保留带合法 provider usage 的空 assistant 作为估算锚点，
      // 旧 hydration 却无条件丢弃它，导致重启前后的 context estimate 不一致。
      if (
        text.trim().length === 0 &&
        reasoning.length === 0 &&
        toolParts.length === 0 &&
        !persistedTokenUsageBaseline(message.info.tokens)
      ) {
        continue;
      }

      const assistant = createRuntimeAssistantEntry(
        text,
        toolParts.map(
          (part): ToolCallInput => ({
            id: part.callID,
            input: part.state.input,
            name: providerToolNameFromPart(part),
          }),
        ),
        reasoning,
        message.info.modelId && message.info.providerId
          ? { modelId: message.info.modelId, providerId: message.info.providerId }
          : undefined,
        message.info.tokens,
      );
      const signature = message.info.metadata?.archiveUsageSignature;
      input.history.addEntries([
        {
          ...assistant,
          ...(typeof signature === "string" && /^[a-f0-9]{64}$/u.test(signature)
            ? { archiveUsageSignature: signature }
            : {}),
        },
      ]);
      appliedMessageCount++;

      for (const part of toolParts) {
        const providerToolName = providerToolNameFromPart(part);
        if (part.state.status === "completed") {
          // 根因：旧实现无条件先读所有 tool attachment artifact，再在 layout 无效时丢弃结果。
          // 修复依据：先校验 modelContentLayout 合法性，仅有效时才读取磁盘/artifact 媒体块。
          const shouldLoadToolMedia =
            Boolean(part.state.attachments?.length) &&
            hasPersistedToolMediaLayout(part.state.metadata?.modelContentLayout);
          const attachmentBlocks = shouldLoadToolMedia
            ? await Promise.all(
                part.state.attachments!.map((attachment) =>
                  filePartToContentBlock(attachment, input.artifactStore),
                ),
              )
            : [];
          const projectedMediaContent =
            attachmentBlocks.length > 0
              ? projectPersistedToolMediaContent(
                  part.state.metadata?.modelContentLayout,
                  attachmentBlocks,
                )
              : undefined;
          const content = projectedMediaContent ?? part.state.output;
          const hint =
            providerToolName === "ToolSearch"
              ? CapabilityDiscoveryHintSchema.safeParse(part.state.metadata?.capabilityDiscovery)
              : undefined;
          const metadata = parseCompletedToolPartMetadata(part.state.metadata);
          const execution = metadata?.execution;
          const modelResult = metadata?.modelResult;
          // 老记录只保存了退出码。退出码大于 1 是明确失败，退出码 1 的搜索语义保留原文。
          const legacyBashError = execution?.cancelled === true || (execution?.exitCode ?? 0) > 1;
          const isBash = providerToolName === "Bash";
          input.history.addEntries([
            createRuntimeToolResultEntry(
              part.callID,
              providerToolName,
              content,
              modelResult?.isError ?? (isBash && legacyBashError),
              {
                capabilityDiscovery: hint?.success ? hint.data : undefined,
                protectToolResult:
                  isBash &&
                  !(modelResult?.bashTerminal ?? (execution?.exitCode === 0 || legacyBashError)),
                readFileState:
                  providerToolName === "Read"
                    ? parseReadFileStateMetadata(part.state.metadata)
                    : undefined,
              },
            ),
          ]);
          continue;
        }

        if (part.state.status === "error") {
          const persistedModelContent = part.state.metadata?.modelContent;
          const shouldLoadToolMedia =
            Boolean(part.state.attachments?.length) &&
            hasPersistedToolMediaLayout(part.state.metadata?.modelContentLayout);
          const attachmentBlocks = shouldLoadToolMedia
            ? await Promise.all(
                part.state.attachments!.map((attachment) =>
                  filePartToContentBlock(attachment, input.artifactStore),
                ),
              )
            : [];
          const media = attachmentBlocks.length
            ? projectPersistedToolMediaContent(
                part.state.metadata?.modelContentLayout,
                attachmentBlocks,
              )
            : undefined;
          // 实时链路使用 ToolExecutionResult.modelContent，但旧恢复逻辑只重放
          // 面向 UI / 日志的 state.error；优先使用持久化字符串并兼容旧 session。
          input.history.addToolResult(
            part.callID,
            providerToolName,
            media ??
              (typeof persistedModelContent === "string"
                ? persistedModelContent
                : part.state.error),
            false,
          );
          continue;
        }

        interruptedToolCount++;
        input.history.addToolResult(part.callID, providerToolName, INTERRUPTED_TOOL_RESULT, false);
      }
    } finally {
      const kind = provenance.get(String(message.info.id));
      if (kind)
        ranges.push({ start, end: input.history.borrowReadOnlyRuntimeEntries().length, kind });
    }
  }
  if (ranges.length > 0) {
    const entries = [...input.history.borrowReadOnlyRuntimeEntries()];
    for (const range of ranges)
      for (let index = range.start; index < range.end; index++) {
        const entry = entries[index]!;
        entries[index] = {
          ...entry,
          metadata: {
            source: entry.metadata?.source ?? "legacy_synthetic",
            ...entry.metadata,
            compactProvenance: range.kind,
          },
        };
      }
    input.history.replaceMessages(entries);
  }
  return {
    appliedMessageCount,
    interruptedToolCount,
    messageCount: activeMessages.length,
    partCount,
  };
}

export function activeSessionMessages(
  messages: MessageWithParts[],
  options: {
    branchCutAfterMessageId?: MessageId;
    includeCompactPreservedSegment?: boolean;
    rewindCreatedMessageId?: MessageId;
    rewindKeptMessageIds?: readonly MessageId[];
    rewindTargetMessageId?: MessageId;
  } = {},
): MessageWithParts[] {
  // 与 scoped handoff 以及最终 capsule 事务复用同一纯投影，避免 compact/rewind 边界漂移。
  return selectActiveSessionTranscript(messages, options);
}

function dedupeParts(parts: MessagePart[]): MessagePart[] {
  const byId = new Map<string, MessagePart>();
  for (const part of parts) {
    byId.set(part.id, part);
  }
  return [...byId.values()];
}

function assistantTextFromParts(parts: MessagePart[]): string {
  const chunks: string[] = [];

  for (const part of parts) {
    if (part.type === "text" && !part.ignored) {
      chunks.push(part.text);
    }
  }

  return chunks.join("\n\n");
}

function assistantReasoningFromParts(parts: MessagePart[]): ModelReasoningContentBlock[] {
  const blocks: ModelReasoningContentBlock[] = [];

  for (const part of parts) {
    if (part.type === "reasoning") {
      blocks.push({
        type: "reasoning",
        text: part.text,
        providerOptions: part.metadata ? { ...part.metadata } : undefined,
      });
    }
  }

  return blocks;
}

function isToolPart(part: MessagePart): part is ToolPart {
  return part.type === "tool";
}

function providerToolNameFromPart(part: ToolPart): string {
  const providerToolName = part.metadata?.providerToolName;
  // 空字符串在 cold hydration 中曾只能依赖 non-empty ToolPart.tool；
  // 必须按字段存在性恢复原值，不能用 truthy 判断把空名重新覆盖成占位值。
  return providerToolName !== undefined && typeof providerToolName === "string"
    ? providerToolName
    : part.tool;
}
