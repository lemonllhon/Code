import type { MessageId, MessagePart, MessageWithParts, ToolPart } from "@lcode/contracts";
import {
  parseReadFileStateMetadata,
  type PersistedReadFileStateMetadata,
} from "../tool/read-file-state-metadata.js";
import {
  createReadFileStateKey,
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

  // 根因：同一大文件在单会话内经历数十次 Read/Edit/Write 时，逐条立即构造 ReadFileStateEntry 与 Buffer.byteLength
  // 会反复物化大量已被后续写入覆盖的旧快照。
  // 修复依据：线性扫描期间按 (workspaceKey, fullReadKey) 仅维护轻量最新候选引用并同步处理 Edit 失效标记，
  // 扫描结束后只对每个文件最终存活的唯一条目分配一次 ReadFileStateEntry。
  interface PendingHydratedCandidate {
    targetMap: ReadFileStateMap;
    metadata: PersistedReadFileStateMetadata;
    contentToolCallId?: string;
    needsContentReplay?: boolean;
  }
  const pendingByScope = new Map<string, Map<string, PendingHydratedCandidate>>();
  const ensurePendingScope = (scopeKey: string) => {
    let map = pendingByScope.get(scopeKey);
    if (!map) pendingByScope.set(scopeKey, (map = new Map()));
    return map;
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
          const scopeMap = pendingByScope.get(invalidation.workspaceKey);
          if (scopeMap) {
            const fullKey = createReadFileStateKey(invalidation.path, 1, undefined);
            if (shouldEvictReadAuthorization(invalidation.reason)) {
              scopeMap.delete(fullKey);
            } else {
              const existing = scopeMap.get(fullKey);
              if (existing) existing.needsContentReplay = true;
            }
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
      if (!isHistoricalFullReadWindow(metadata)) continue;

      const scopeKey = key || primary;
      const targetMap = key ? workspaceReadState(states, key) : input.readFileState;
      const scopeMap = ensurePendingScope(scopeKey);
      const fullKey = createReadFileStateKey(metadata.path, 1, undefined);
      if (part.tool === "Read") {
        const contentToolCallId =
          typeof part.state.output === "string" &&
          part.state.output.startsWith(READ_FILE_UNCHANGED_STUB)
            ? scopeMap.get(fullKey)?.contentToolCallId
            : part.callID;
        scopeMap.set(fullKey, {
          targetMap,
          metadata,
          contentToolCallId,
          needsContentReplay: metadata.needsContentReplay,
        });
      } else {
        scopeMap.set(fullKey, {
          targetMap,
          metadata,
          contentToolCallId: metadata.contentToolCallId,
          needsContentReplay:
            metadata.needsContentReplay ??
            (metadata.tool === "Edit" ||
              Boolean(metadata.normalizedContentSha256 && metadata.content.length === 0)),
        });
      }
      result.restoredCount++;
    }
  }

  for (const scopeMap of pendingByScope.values()) {
    for (const [fullKey, candidate] of scopeMap) {
      const { metadata } = candidate;
      candidate.targetMap.set(fullKey, {
        path: metadata.path,
        content: metadata.content,
        ...(metadata.normalizedContentSha256
          ? { normalizedContentSha256: metadata.normalizedContentSha256 }
          : {}),
        offset: undefined,
        limit: undefined,
        isPartialView: metadata.isPartialView ?? false,
        readAt: new Date(metadata.readAtMs),
        sourceTool: metadata.tool,
        needsContentReplay: candidate.needsContentReplay,
        ...(candidate.contentToolCallId ? { contentToolCallId: candidate.contentToolCallId } : {}),
        revisionId: metadata.revisionId,
        mtimeMs: normalizeReadFileStateMtimeMs(metadata.mtimeMs),
        sizeBytes: metadata.sizeBytes,
      });
    }
  }

  return result;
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
