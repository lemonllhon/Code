import type { MessageId, MessagePart, MessageWithParts, ToolPart } from "@lcode/contracts";
import {
  parseReadFileStateMetadata,
  type PersistedReadFileStateTool,
  type PersistedReadFileStateMetadata,
} from "../tool/read-file-state-metadata.js";
import {
  createReadFileStateKey,
  invalidateReadFileState,
  markReadFileStateNeedsContentReplay,
  workspaceReadState,
  normalizeReadFileStateMtimeMs,
  READ_FILE_UNCHANGED_STUB,
} from "../tool/read-file-state.js";
import {
  parseReadFileStateInvalidation,
  shouldEvictReadAuthorization,
} from "../tool/read-file-state-invalidation.js";
import type { ReadFileStateMap } from "../tool/types.js";
import { activeSessionMessages } from "./session-history-hydrator.js";

export interface ReadFileStateHydrationResult {
  restoredCount: number;
  skippedRangeReadCount: number;
  skippedUnreadableEditCount: number;
}

type CompletedToolPart = ToolPart & {
  state: ToolPart["state"] & {
    output: unknown;
    status: "completed";
  };
};

export async function hydrateReadFileStateFromSession(input: {
  activeMessages?: MessageWithParts[];
  branchCutAfterMessageId?: MessageId;
  messages: MessageWithParts[];
  readFileState: ReadFileStateMap;
  rewindCreatedMessageId?: MessageId;
  rewindKeptMessageIds?: readonly MessageId[];
  rewindTargetMessageId?: MessageId;
  workingDirectory: string;
  workspaceRoot: string;
  workspaceIdentity?: string;
  workspaceReadStates?: Map<string, ReadFileStateMap>;
  hasProjectRouting?: boolean;
}): Promise<ReadFileStateHydrationResult> {
  const primary = input.workspaceIdentity?.trim() || input.workspaceRoot;
  const states = input.workspaceReadStates ?? new Map<string, ReadFileStateMap>();
  for (const state of states.values()) state.clear();
  states.clear();
  input.readFileState.clear();
  states.set(primary, input.readFileState);
  const activeMessages =
    input.activeMessages ??
    activeSessionMessages(input.messages, {
      branchCutAfterMessageId: input.branchCutAfterMessageId,
      includeCompactPreservedSegment: false,
      rewindCreatedMessageId: input.rewindCreatedMessageId,
      rewindKeptMessageIds: input.rewindKeptMessageIds,
      rewindTargetMessageId: input.rewindTargetMessageId,
    });

  const result: ReadFileStateHydrationResult = {
    restoredCount: 0,
    skippedRangeReadCount: 0,
    skippedUnreadableEditCount: 0,
  };

  let legacyProjectTurn = false;
  for (const message of activeMessages) {
    if (message.info.role === "user") {
      const intent = asRecord(message.info.metadata?.conversationInputIntent);
      if (!message.info.synthetic) legacyProjectTurn = Boolean(intent?.projectContext);
      continue;
    }

    for (const part of dedupeParts(message.parts)) {
      if (part.type === "tool" && part.tool === "Edit" && part.state.status === "error") {
        // 按恢复原因区分冷恢复语义：stale/missing/partial 必须撤销授权；
        // old_string_not_found/ambiguous 保留同版本授权并标记 needsContentReplay。
        const invalidation = parseReadFileStateInvalidation(part.state.metadata);
        if (invalidation) {
          const targetState = states.get(invalidation.workspaceKey);
          if (shouldEvictReadAuthorization(invalidation.reason)) {
            invalidateReadFileState(targetState, invalidation.path);
          } else {
            markReadFileStateNeedsContentReplay(targetState, invalidation.path);
          }
        }
      }
      if (!isCompletedToolPart(part)) continue;
      if (part.tool === "Read" && !isHistoricalFullReadWindow(asRecord(part.state.input) ?? {})) {
        // 范围观察只在原运行时有效，重开后由下次显式 Read 核实。
        result.skippedRangeReadCount++;
        continue;
      }
      const metadata = parseReadFileStateMetadata(part.state.metadata);
      if (!metadata || metadata.tool !== part.tool) continue;
      const key = metadata.workspaceKey;
      // 旧路由记录没有稳定来源，不能把成员证据写到当前主工作区。
      if (
        !key &&
        (input.hasProjectRouting ||
          legacyProjectTurn ||
          asRecord(part.state.input)?.projectMemberId)
      )
        continue;
      if (key && key !== primary && !input.workspaceReadStates) continue;
      const readFileState = key ? workspaceReadState(states, key) : input.readFileState;

      if (!isHistoricalFullReadWindow(metadata)) continue;
      if (part.tool === "Read") restoreReadToolState(readFileState, part, metadata);
      else restoreMetadataToolState(readFileState, metadata);
      result.restoredCount++;
    }
  }

  return result;
}

function restoreReadToolState(
  readFileState: ReadFileStateMap,
  part: CompletedToolPart,
  metadata: PersistedReadFileStateMetadata,
): void {
  setFullReadState(readFileState, metadata.path, metadata.content, {
    // resume 不再从 provider-visible cat-n 文本恢复 Read 状态；只有带
    // mtimeMs/revisionId/sizeBytes 的结构化 metadata 才能支撑后续 stale guard。
    isPartialView: metadata.isPartialView,
    mtimeMs: normalizeReadFileStateMtimeMs(metadata.mtimeMs),
    readAt: new Date(metadata.readAtMs),
    revisionId: metadata.revisionId,
    sizeBytes: metadata.sizeBytes,
    sourceTool: metadata.tool,
    // file_unchanged 沿用上次产生正文的调用身份。
    contentToolCallId: part.state.output.startsWith(READ_FILE_UNCHANGED_STUB)
      ? readFileState.get(createReadFileStateKey(metadata.path, 1, undefined))?.contentToolCallId
      : part.callID,
  });
}

function restoreMetadataToolState(
  readFileState: ReadFileStateMap,
  metadata: PersistedReadFileStateMetadata,
): void {
  // Write/Edit 的历史 tool part 不能在 resume 时读取当前磁盘来“补全”状态；
  // 外部手动保存会被误认证为 agent 已读。这里只恢复成功时持久化的完整快照。
  setFullReadState(readFileState, metadata.path, metadata.content, {
    isPartialView: metadata.isPartialView,
    mtimeMs: normalizeReadFileStateMtimeMs(metadata.mtimeMs),
    readAt: new Date(metadata.readAtMs),
    revisionId: metadata.revisionId,
    sizeBytes: metadata.sizeBytes,
    sourceTool: metadata.tool,
    // 旧 Edit 收据缺少可见范围，只恢复写前版本，显式 Read 重新交付正文。
    needsContentReplay: metadata.needsContentReplay ?? metadata.tool === "Edit",
    contentToolCallId: metadata.contentToolCallId,
  });
}

function setFullReadState(
  readFileState: ReadFileStateMap,
  filePath: string,
  content: string,
  metadata: {
    isPartialView?: boolean;
    mtimeMs?: number;
    readAt: Date;
    revisionId?: string;
    sizeBytes?: number;
    sourceTool?: PersistedReadFileStateTool;
    contentToolCallId?: string;
    needsContentReplay?: boolean;
  },
): void {
  readFileState.set(createReadFileStateKey(filePath, 1, undefined), {
    path: filePath,
    content,
    offset: undefined,
    limit: undefined,
    isPartialView: metadata.isPartialView ?? false,
    readAt: metadata.readAt,
    sourceTool: metadata.sourceTool,
    needsContentReplay: metadata.needsContentReplay,
    ...(metadata.contentToolCallId ? { contentToolCallId: metadata.contentToolCallId } : {}),
    revisionId: metadata.revisionId,
    mtimeMs: metadata.mtimeMs,
    sizeBytes: metadata.sizeBytes ?? Buffer.byteLength(content, "utf8"),
  });
}

interface HistoricalReadWindow {
  limit?: number;
  offset?: number;
}

function isHistoricalFullReadWindow({ offset, limit }: HistoricalReadWindow): boolean {
  return (offset ?? 1) <= 1 && limit === undefined;
}

function dedupeParts(parts: MessagePart[]): MessagePart[] {
  const byId = new Map<string, MessagePart>();
  for (const part of parts) {
    byId.set(part.id, part);
  }
  return [...byId.values()];
}

function isCompletedToolPart(part: MessagePart): part is CompletedToolPart {
  return part.type === "tool" && part.state.status === "completed" && "output" in part.state;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}
