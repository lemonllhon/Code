import {
  RewindScope,
  SessionEventType,
  parseCheckpointCreatedPayload,
  parseWorkspaceCheckpointArtifact,
  type DiffHunk,
  type SessionEvent,
  type TurnFileChangeSummary,
  type TurnId,
  type WorkspaceCheckpointArtifact,
} from "@lcode/contracts";
import type { V4ConversationFileChangesResult } from "@lcode/shared/lcode-protocol-v4";
import { structuredPatch } from "diff";
import { resolveWorkspaceCheckpointAfterContent as resolveCheckpointAfterContent } from "../checkpoint-file-content.js";

type CheckpointFileEntry = WorkspaceCheckpointArtifact["files"][number];

interface FileChangeAggregate {
  /** 按写入顺序保存快照条目；单写且已有 structuredPatch 时跳过 applyPatch，多写时仅从尾部惰性解析。 */
  checkpointFiles: CheckpointFileEntry[];
  beforeContent: string | null;
  fallbackAdditions: number;
  fallbackDeletions: number;
  patches: DiffHunk[];
  path: string;
  toolNames: Set<string>;
  writeCount: number;
}

export interface WorkspaceCheckpointWithTurn {
  checkpoint: ReturnType<typeof parseCheckpointCreatedPayload>;
  turnId: string | null;
}

export type ReadArtifact = (snapshotRef: string) => Promise<string>;
export const MAX_PARALLEL_ARTIFACT_READS = 8;

function isSplitProductTurnId(turnId: string | null | undefined): boolean {
  return Boolean(turnId?.includes("~"));
}

function isWorkspaceCheckpoint(
  checkpoint: ReturnType<typeof parseCheckpointCreatedPayload>,
): boolean {
  return checkpoint.scope === RewindScope.Workspace || checkpoint.scope === RewindScope.Both;
}

function rawCheckpointTargetMessageId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as { targetMessageId?: unknown; messageId?: unknown };
  const raw = record.targetMessageId ?? record.messageId;
  return typeof raw === "string" ? raw : null;
}

function parseWorkspaceCheckpoint(event: SessionEvent): WorkspaceCheckpointWithTurn | null {
  const checkpoint = parseCheckpointCreatedPayload(event.payload);
  if (!isWorkspaceCheckpoint(checkpoint)) return null;
  return { checkpoint, turnId: event.turnId ? String(event.turnId) : null };
}

function selectWorkspaceCheckpointsForFileSummary(
  events: readonly SessionEvent[],
  messageIds: readonly string[],
  targetTurnId?: TurnId | null,
): WorkspaceCheckpointWithTurn[] {
  const messageIdSet = new Set(messageIds);
  // 根因：长会话可含千级 checkpoint，过去每次单轮 fileChanges 查询都对全部事件执行 Zod 解析。
  // 修复依据：先按原始 targetMessageId/messageId（以及兜底 turnId）粗筛候选事件，仅对命中项严格解析。
  const byMessageId: WorkspaceCheckpointWithTurn[] = [];
  for (const event of events) {
    if (event.type !== SessionEventType.CheckpointCreated) continue;
    const rawTarget = rawCheckpointTargetMessageId(event.payload);
    if (rawTarget === null || !messageIdSet.has(rawTarget)) continue;
    const parsed = parseWorkspaceCheckpoint(event);
    if (
      parsed &&
      messageIdSet.has(String(parsed.checkpoint.targetMessageId ?? parsed.checkpoint.messageId))
    ) {
      byMessageId.push(parsed);
    }
  }
  if (byMessageId.length > 0 || !targetTurnId || isSplitProductTurnId(String(targetTurnId))) {
    return byMessageId;
  }

  // 旧事件和缺失 user messageId 映射的普通 TurnStarted
  // 只能用事件 turnId 兜底。split product turn 带 "~q" 后缀，禁止按 runtime turnId
  // 合并，避免 queued/drained 场景串轮。
  const expectedTurnId = String(targetTurnId);
  const byTurnId: WorkspaceCheckpointWithTurn[] = [];
  for (const event of events) {
    if (event.type !== SessionEventType.CheckpointCreated) continue;
    if (!event.turnId || String(event.turnId) !== expectedTurnId) continue;
    const parsed = parseWorkspaceCheckpoint(event);
    if (parsed) byTurnId.push(parsed);
  }
  return byTurnId;
}

function readModelCompleteFileChangesFallback(
  events: readonly SessionEvent[],
  targetTurnId?: TurnId | null,
): V4ConversationFileChangesResult | null {
  if (!targetTurnId || isSplitProductTurnId(String(targetTurnId))) {
    return null;
  }
  const event = [...events]
    .reverse()
    .find(
      (candidate) =>
        candidate.type === SessionEventType.ModelComplete &&
        String(candidate.turnId ?? "") === String(targetTurnId),
    );
  const fileChanges = (event?.payload as { fileChanges?: unknown } | undefined)?.fileChanges;
  if (typeof fileChanges !== "object" || fileChanges === null) {
    return null;
  }
  const rawItems = (fileChanges as { items?: unknown }).items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return null;
  }
  const items = rawItems
    .flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const record = item as Record<string, unknown>;
      if (typeof record.path !== "string" || record.path.length === 0) return [];
      return [
        {
          path: record.path,
          additions:
            typeof record.additions === "number" && record.additions > 0 ? record.additions : 0,
          deletions:
            typeof record.deletions === "number" && record.deletions > 0 ? record.deletions : 0,
          writeCount:
            typeof record.writeCount === "number" && record.writeCount > 0 ? record.writeCount : 1,
          toolNames: [] as string[],
          patches: [] as DiffHunk[],
        },
      ];
    })
    .sort((left, right) => left.path.localeCompare(right.path));
  if (items.length === 0) return null;
  return {
    files: items.length,
    additions: items.reduce((total, item) => total + item.additions, 0),
    deletions: items.reduce((total, item) => total + item.deletions, 0),
    items,
  };
}

async function aggregateWorkspaceCheckpoints(
  checkpoints: readonly WorkspaceCheckpointWithTurn[],
  readArtifact: ReadArtifact,
  concurrency = 1,
): Promise<V4ConversationFileChangesResult> {
  const byPath = new Map<string, FileChangeAggregate>();

  // 同一轮可含数十次独立文件读取；按写入顺序消费限量预取的结果，避免 I/O 串行或净差异颠倒。
  for await (const raw of readCheckpointsInOrder(checkpoints, readArtifact, concurrency)) {
    const artifact = parseWorkspaceCheckpointArtifact(JSON.parse(raw));
    for (const file of artifact.files) {
      const fallback = countPatchLines(file.structuredPatch);
      const existing = byPath.get(file.path);
      if (!existing) {
        byPath.set(file.path, {
          checkpointFiles: [file],
          beforeContent: file.beforeContent,
          fallbackAdditions: fallback.additions,
          fallbackDeletions: fallback.deletions,
          patches: [...file.structuredPatch],
          path: file.path,
          toolNames: new Set([artifact.toolName]),
          writeCount: 1,
        });
        continue;
      }
      existing.checkpointFiles.push(file);
      existing.fallbackAdditions += fallback.additions;
      existing.fallbackDeletions += fallback.deletions;
      existing.patches.push(...file.structuredPatch);
      existing.toolNames.add(artifact.toolName);
      existing.writeCount += 1;
    }
  }

  const items = Array.from(byPath.values())
    .map((entry) => {
      // 根因：单轮只写一次且快照已有非空 structuredPatch 时，过去先 applyPatch 还原全文再
      // structuredPatch 重算整文件 diff，在千级 checkpoint 长会话冷打开时浪费大量主线程 CPU。
      // 修复依据：单写直接复用已有 structuredPatch 与行列统计；多写或缺少 patch 时再从最后一条
      // 可还原内容的快照惰性解析 afterContent 计算净 diff，保留首次写入前到末次写入后的净变更语义。
      const reuseSingleWritePatch = entry.writeCount === 1 && entry.patches.length > 0;
      const afterContent = reuseSingleWritePatch
        ? undefined
        : resolveLatestCheckpointAfterContent(entry.checkpointFiles);
      const patches =
        afterContent === undefined
          ? entry.patches
          : createFinalPatch(entry.path, entry.beforeContent ?? "", afterContent);
      const stat =
        afterContent === undefined
          ? {
              additions: entry.fallbackAdditions,
              deletions: entry.fallbackDeletions,
            }
          : countPatchLines(patches);
      return {
        path: entry.path,
        additions: stat.additions,
        deletions: stat.deletions,
        writeCount: entry.writeCount,
        toolNames: Array.from(entry.toolNames).sort(),
        patches,
      };
    })
    .sort((left, right) => left.path.localeCompare(right.path));

  return {
    files: items.length,
    additions: items.reduce((total, item) => total + item.additions, 0),
    deletions: items.reduce((total, item) => total + item.deletions, 0),
    items,
  };
}

function resolveLatestCheckpointAfterContent(
  files: readonly CheckpointFileEntry[],
): string | undefined {
  for (let index = files.length - 1; index >= 0; index -= 1) {
    const candidate = files[index];
    if (!candidate) continue;
    const afterContent = resolveCheckpointAfterContent(candidate);
    if (afterContent !== undefined) return afterContent;
  }
  return undefined;
}

async function* readCheckpointsInOrder(
  checkpoints: readonly WorkspaceCheckpointWithTurn[],
  readArtifact: ReadArtifact,
  concurrency: number,
) {
  for (let offset = 0; offset < checkpoints.length; offset += concurrency) {
    const batch = checkpoints.slice(offset, offset + concurrency);
    const results = await Promise.allSettled(
      batch.map(({ checkpoint }) => readArtifact(checkpoint.snapshotRef)),
    );
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      yield result.value;
    }
  }
}

export async function readConversationFileChangesFromEvents(input: {
  events: readonly SessionEvent[];
  messageIds: readonly string[];
  readArtifact: ReadArtifact;
  targetTurnId?: TurnId | null;
}): Promise<V4ConversationFileChangesResult> {
  const checkpoints = selectWorkspaceCheckpointsForFileSummary(
    input.events,
    input.messageIds,
    input.targetTurnId,
  );
  const result = await aggregateWorkspaceCheckpoints(checkpoints, input.readArtifact);
  if (result.items.length > 0) return result;
  return (
    readModelCompleteFileChangesFallback(input.events, input.targetTurnId) ?? {
      files: 0,
      additions: 0,
      deletions: 0,
      items: [],
    }
  );
}

export function groupWorkspaceCheckpointsByMessageId(
  events: readonly SessionEvent[],
  messageIds: readonly string[],
): Map<string, WorkspaceCheckpointWithTurn[]> {
  const durableMessageIds = new Set(messageIds);
  const checkpointsByMessageId = new Map<string, WorkspaceCheckpointWithTurn[]>();
  for (const event of events) {
    if (event.type !== SessionEventType.CheckpointCreated) continue;
    const rawTarget = rawCheckpointTargetMessageId(event.payload);
    if (rawTarget === null || !durableMessageIds.has(rawTarget)) continue;
    const entry = parseWorkspaceCheckpoint(event);
    if (!entry) continue;
    const messageId = String(entry.checkpoint.targetMessageId ?? entry.checkpoint.messageId);
    if (!durableMessageIds.has(messageId)) continue;
    const entries = checkpointsByMessageId.get(messageId) ?? [];
    entries.push(entry);
    checkpointsByMessageId.set(messageId, entries);
  }
  return checkpointsByMessageId;
}

export async function aggregateCheckpointGroupToTurnSummary(input: {
  checkpoints: readonly WorkspaceCheckpointWithTurn[];
  concurrency?: number;
  readArtifact: ReadArtifact;
}): Promise<TurnFileChangeSummary | null> {
  const result = await aggregateWorkspaceCheckpoints(
    input.checkpoints,
    input.readArtifact,
    input.concurrency ?? 1,
  );
  if (result.items.length === 0) return null;
  return {
    additions: result.additions,
    deletions: result.deletions,
    files: result.files,
    items: result.items.map((item) => ({
      additions: item.additions,
      deletions: item.deletions,
      path: item.path,
      toolNames: item.toolNames,
      writeCount: item.writeCount,
    })),
  };
}

export async function buildColdFileChangeSummariesForGroups(input: {
  groups: ReadonlyArray<readonly [string, readonly WorkspaceCheckpointWithTurn[]]>;
  onArtifactError?: (messageId: string, error: unknown) => void;
  readArtifact: ReadArtifact;
}): Promise<Map<string, TurnFileChangeSummary>> {
  const summaries = new Map<string, TurnFileChangeSummary>();
  let cursor = 0;
  const workerCount = Math.min(MAX_PARALLEL_ARTIFACT_READS, input.groups.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < input.groups.length) {
        const group = input.groups[cursor];
        cursor += 1;
        if (!group) continue;
        const [messageId, checkpoints] = group;
        try {
          const summary = await aggregateCheckpointGroupToTurnSummary({
            checkpoints,
            concurrency: Math.floor(MAX_PARALLEL_ARTIFACT_READS / workerCount),
            readArtifact: input.readArtifact,
          });
          if (summary) summaries.set(messageId, summary);
        } catch (error) {
          input.onArtifactError?.(messageId, error);
        }
      }
    }),
  );
  return summaries;
}

export async function buildColdFileChangeSummaries(input: {
  events: readonly SessionEvent[];
  messageIds: readonly string[];
  onArtifactError?: (messageId: string, error: unknown) => void;
  readArtifact: ReadArtifact;
}): Promise<ReadonlyMap<string, TurnFileChangeSummary>> {
  const checkpointsByMessageId = groupWorkspaceCheckpointsByMessageId(
    input.events,
    input.messageIds,
  );
  return buildColdFileChangeSummariesForGroups({
    groups: [...checkpointsByMessageId.entries()],
    onArtifactError: input.onArtifactError,
    readArtifact: input.readArtifact,
  });
}

function createFinalPatch(path: string, beforeContent: string, afterContent: string): DiffHunk[] {
  return (
    structuredPatch(path, path, beforeContent, afterContent, undefined, undefined, {
      timeout: 5_000,
    })?.hunks ?? []
  );
}

function countPatchLines(hunks: readonly DiffHunk[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) additions += 1;
      if (line.startsWith("-")) deletions += 1;
    }
  }
  return { additions, deletions };
}
