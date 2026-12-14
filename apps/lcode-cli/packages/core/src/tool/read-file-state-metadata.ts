import { ReadOutputSchema } from "@lcode/contracts";
import { computeNormalizedContentSha256, createReadFileStateKey } from "./read-file-state.js";
import type { ReadFileStateEntry, ReadFileStateMap } from "./types.js";

export const READ_FILE_STATE_METADATA_SCHEMA_VERSION = 1;
export const PERSISTED_WRITE_EDIT_INLINE_CONTENT_LIMIT_BYTES = 16_384;
export type PersistedReadFileStateTool = "Read" | "Write" | "Edit";

export interface PersistedReadFileStateMetadata {
  schemaVersion: typeof READ_FILE_STATE_METADATA_SCHEMA_VERSION;
  tool: PersistedReadFileStateTool;
  path: string;
  content: string;
  normalizedContentSha256?: string;
  offset?: number;
  limit?: number;
  workspaceKey?: string;
  needsContentReplay?: boolean;
  contentToolCallId?: string;
  isPartialView: boolean;
  readAtMs: number;
  revisionId: string;
  mtimeMs: number;
  sizeBytes: number;
}

export function createReadFileStateMetadata(input: {
  completedAt: Date;
  output: unknown;
  readFileState?: ReadFileStateMap;
  toolInput: unknown;
  toolName: string;
}): PersistedReadFileStateMetadata | undefined {
  if (input.toolName !== "Read") return undefined;

  const parsedOutput = ReadOutputSchema.safeParse(input.output);
  if (!parsedOutput.success) return undefined;
  const output = parsedOutput.data;
  if (output.type !== "text" && output.type !== "file_unchanged") return undefined;

  const toolInput = asRecord(input.toolInput);
  const adaptive = output.type === "text" && output.selection;
  const offset = adaptive
    ? output.startLine
    : toolInput
      ? numberField(toolInput, "offset")
      : undefined;
  const limit = adaptive
    ? output.startLine === 1 && adaptive.reachedEOF
      ? undefined
      : output.numLines
    : toolInput
      ? numberField(toolInput, "limit")
      : undefined;
  const entry = input.readFileState?.get(
    createReadFileStateKey(output.filePath, offset === undefined ? 1 : offset, limit),
  );
  return createReadFileStateMetadataFromEntry({
    completedAt: input.completedAt,
    entry,
    toolName: "Read",
  });
}

export function createReadFileStateMetadataFromEntry(input: {
  completedAt: Date;
  entry?: ReadFileStateEntry;
  toolName: PersistedReadFileStateTool;
}): PersistedReadFileStateMetadata | undefined {
  const entry = input.entry;
  if (!entry) return undefined;
  if (entry.mtimeMs === undefined || entry.sizeBytes === undefined || !entry.revisionId) {
    // resume stale guard 必须恢复文件时间戳和 adapter revision；
    // 缺 freshness metadata 的历史文件状态不能冒充已读，否则会放过 stale 写入。
    return undefined;
  }

  // 根因：Edit / Write 此前每次写入都把整份数百 KB 文件全文重复落入 SQLite part.state.metadata.readFileState，
  // 几十次编辑即可累积上千万字节冗余 JSON，拖慢冷恢复读取与反序列化。
  // 修复依据：对超 16 KiB 的全量窗口 Edit / Write 仅持久化归一化正文 SHA-256 与 revision/mtime/size 元数据，
  // 内存中 ReadFileStateEntry 仍保留原文，冷恢复后由 hasReadStateChanged 按 SHA-256 精确校验写前新鲜度。
  const isFullWindowWriteOrEdit =
    (input.toolName === "Edit" || input.toolName === "Write") &&
    (entry.offset ?? 1) <= 1 &&
    entry.limit === undefined;
  const slimmedDigest =
    isFullWindowWriteOrEdit &&
    (entry.normalizedContentSha256 !== undefined ||
      Buffer.byteLength(entry.content, "utf8") > PERSISTED_WRITE_EDIT_INLINE_CONTENT_LIMIT_BYTES)
      ? (entry.normalizedContentSha256 ?? computeNormalizedContentSha256(entry.content))
      : undefined;

  return {
    schemaVersion: READ_FILE_STATE_METADATA_SCHEMA_VERSION,
    tool: input.toolName,
    path: entry.path,
    content: slimmedDigest ? "" : entry.content,
    ...(slimmedDigest ? { normalizedContentSha256: slimmedDigest } : {}),
    ...(entry.offset === undefined ? {} : { offset: entry.offset }),
    ...(entry.limit === undefined ? {} : { limit: entry.limit }),
    ...(entry.contentToolCallId ? { contentToolCallId: entry.contentToolCallId } : {}),
    ...(entry.needsContentReplay === undefined
      ? {}
      : { needsContentReplay: entry.needsContentReplay }),
    isPartialView: entry.isPartialView,
    readAtMs: input.completedAt.getTime(),
    revisionId: entry.revisionId,
    mtimeMs: entry.mtimeMs,
    sizeBytes: entry.sizeBytes,
  };
}

export function parseReadFileStateMetadata(
  metadata: unknown,
): PersistedReadFileStateMetadata | undefined {
  const record = asRecord(metadata);
  if (!record) return undefined;
  const readState = asRecord(record.readFileState);
  if (!readState) return undefined;

  if (readState.schemaVersion !== READ_FILE_STATE_METADATA_SCHEMA_VERSION) return undefined;
  const tool = stringField(readState, "tool");
  if (!isPersistedReadFileStateTool(tool)) return undefined;

  const path = stringField(readState, "path");
  const content = stringField(readState, "content");
  const readAtMs = numberField(readState, "readAtMs");
  const isPartialView = booleanField(readState, "isPartialView");
  const revisionId = stringField(readState, "revisionId");
  const mtimeMs = numberField(readState, "mtimeMs");
  const sizeBytes = numberField(readState, "sizeBytes");
  if (
    !path ||
    content === undefined ||
    readAtMs === undefined ||
    isPartialView === undefined ||
    !revisionId ||
    mtimeMs === undefined ||
    sizeBytes === undefined
  ) {
    return undefined;
  }
  const offset = numberField(readState, "offset");
  const limit = numberField(readState, "limit");
  const normalizedContentSha256 = stringField(readState, "normalizedContentSha256");

  return {
    schemaVersion: READ_FILE_STATE_METADATA_SCHEMA_VERSION,
    tool,
    workspaceKey: stringField(readState, "workspaceKey"),
    contentToolCallId: stringField(readState, "contentToolCallId"),
    needsContentReplay: booleanField(readState, "needsContentReplay"),
    path,
    content,
    ...(normalizedContentSha256 ? { normalizedContentSha256 } : {}),
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    isPartialView,
    readAtMs,
    revisionId,
    mtimeMs,
    sizeBytes,
  };
}

function isPersistedReadFileStateTool(value: unknown): value is PersistedReadFileStateTool {
  return value === "Read" || value === "Write" || value === "Edit";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function booleanField(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}
