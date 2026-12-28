import {
  MEMORY_RECALL_PROJECTION_MAX_ITEMS,
  MUTED_MEMORY_RECALL_MAX_ITEMS,
  MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE,
  normalizeMutedMemoryFilename,
  type MemoryRecallItem,
} from "@lcode/shared/lcode-protocol-v4";
import type { SessionEntryInfo } from "@lcode/contracts";
import { CoreErrorType, SessionEventType, createCoreError, type TraceContext } from "../deps.js";
import type { MemoryRecallResult } from "../../memory/recall/types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { evictLiveTurnOverlaySource } from "./turn-live-overlay-cache.js";

const MEMORY_RECALL_TITLE_MAX_CHARS = 120;
const MEMORY_RECALL_DESCRIPTION_MAX_CHARS = 240;

export interface SetMutedMemoryRecallOptions {
  filename: string;
  muted: boolean;
  traceContext?: TraceContext;
}

export interface SetMutedMemoryRecallResult {
  changed: boolean;
  mutedFilenames: string[];
}

export function parseMutedMemoryFilenamesFromEntryData(data: unknown): string[] | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const raw = (data as Record<string, unknown>).filenames;
  if (!Array.isArray(raw)) return undefined;
  const set = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const normalized = normalizeMutedMemoryFilename(item);
    if (!normalized) continue;
    set.add(normalized);
    if (set.size >= MUTED_MEMORY_RECALL_MAX_ITEMS) break;
  }
  return [...set].sort();
}

export function mutedMemoryFilenamesFromSessionEntries(
  entries: readonly SessionEntryInfo[],
): string[] {
  let latest: SessionEntryInfo | undefined;
  let latestUpdated = -Infinity;
  for (const entry of entries) {
    if (entry.type !== MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE) continue;
    const updated = entry.time?.updated ?? entry.time?.created ?? 0;
    if (!latest || updated >= latestUpdated) {
      latest = entry;
      latestUpdated = updated;
    }
  }
  return latest ? (parseMutedMemoryFilenamesFromEntryData(latest.data) ?? []) : [];
}

function getOrCreateMutedSet(runtime: AgentRuntimeInternal): Set<string> {
  if (!runtime.mutedMemoryFilenames) {
    runtime.mutedMemoryFilenames = new Set<string>();
  }
  return runtime.mutedMemoryFilenames;
}

export async function ensureMutedMemoryRecallLoaded(runtime: AgentRuntimeInternal): Promise<void> {
  if (runtime.mutedMemoryRecallLoaded) return;
  runtime.mutedMemoryRecallLoaded = true;
  if (!runtime.sessionStore?.sessionEntries) return;
  try {
    const entries = await runtime.sessionStore.sessionEntries({
      sessionID: runtime.sessionId,
      type: MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE,
    });
    const restored = mutedMemoryFilenamesFromSessionEntries(entries);
    if (restored.length > 0) {
      const target = getOrCreateMutedSet(runtime);
      for (const filename of restored) {
        if (target.size >= MUTED_MEMORY_RECALL_MAX_ITEMS) break;
        target.add(filename);
      }
    }
  } catch (error) {
    runtime.logger?.warn("Failed to restore muted memory recall entries", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "memory.recall_mute.restore_failed",
      module: "core.runtime",
      sessionId: runtime.sessionId,
    });
  }
}

export async function flushPendingMutedMemoryRecallIfPersisted(
  runtime: AgentRuntimeInternal,
): Promise<void> {
  if (!runtime.mutedMemoryRecallDirty) return;
  if (!runtime.sessionPersisted || !runtime.sessionStore?.saveSessionEntry) return;
  const filenames = [...getOrCreateMutedSet(runtime)].sort();
  await persistMutedMemoryFilenames(runtime, filenames);
  runtime.mutedMemoryRecallDirty = false;
}

async function persistMutedMemoryFilenames(
  runtime: AgentRuntimeInternal,
  filenames: readonly string[],
): Promise<void> {
  if (!runtime.sessionPersisted || !runtime.sessionStore?.saveSessionEntry) {
    runtime.mutedMemoryRecallDirty = true;
    return;
  }
  const now = Date.now();
  await runtime.sessionStore.saveSessionEntry({
    id: `${runtime.sessionId}:${MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE}`,
    sessionID: runtime.sessionId,
    type: MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE,
    touchSession: false,
    time: { created: now, updated: now },
    data: { version: 1, filenames: [...filenames] },
  });
  runtime.mutedMemoryRecallDirty = false;
}

export async function setMutedMemoryRecall(
  this: AgentRuntimeInternal,
  options: SetMutedMemoryRecallOptions,
): Promise<SetMutedMemoryRecallResult> {
  const normalized = normalizeMutedMemoryFilename(options.filename);
  if (!normalized) {
    throw createCoreError(
      CoreErrorType.InvalidInput,
      `Invalid memory recall filename: ${options.filename}`,
      { recoverable: true },
    );
  }
  await ensureMutedMemoryRecallLoaded(this);
  const current = getOrCreateMutedSet(this);
  const currentlyMuted = current.has(normalized);
  if (currentlyMuted === options.muted) {
    return { changed: false, mutedFilenames: [...current].sort() };
  }

  const next = new Set(current);
  if (options.muted) {
    if (next.size >= MUTED_MEMORY_RECALL_MAX_ITEMS) {
      throw createCoreError(
        CoreErrorType.InvalidInput,
        `Muted memory recall limit reached (${MUTED_MEMORY_RECALL_MAX_ITEMS})`,
        { recoverable: true },
      );
    }
    next.add(normalized);
  } else {
    next.delete(normalized);
  }

  const sorted = [...next].sort();
  // 先落盘再改内存并发布事件，避免持久化失败导致运行态与存储分裂。
  await persistMutedMemoryFilenames(this, sorted);
  this.mutedMemoryFilenames = next;
  // 屏蔽或恢复记忆后必须淘汰跨轮保活的旧 memory_recall overlay，确保下一轮模型请求不再携带已屏蔽正文。
  evictLiveTurnOverlaySource(this, "memory_recall");

  const trace = options.traceContext ?? this.rootTraceContext;
  await this.appendEvent(
    this.createEvent(SessionEventType.MemoryRecallMuteChanged, { mutedFilenames: sorted }, trace),
    trace,
  );
  return { changed: true, mutedFilenames: sorted };
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function deriveMemoryTitle(filename: string, description?: string): string {
  const firstLine = description
    ?.split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine) {
    return truncateText(firstLine, MEMORY_RECALL_TITLE_MAX_CHARS);
  }
  const base = filename.split("/").at(-1) ?? filename;
  const stem = base.replace(/\.md$/iu, "").trim();
  const readable = stem.replace(/[-_]+/gu, " ").trim() || base;
  return truncateText(readable, MEMORY_RECALL_TITLE_MAX_CHARS);
}

/**
 * 将记忆召回结果裁剪为只读元信息列表：绝不暴露绝对 filePath 或原始正文 content。
 */
export function toMemoryRecallItems(
  results: readonly MemoryRecallResult[],
  candidates: readonly MemoryRecallResult[] = [],
): MemoryRecallItem[] {
  const items: MemoryRecallItem[] = [];
  const seen = new Set<string>();
  const append = (result: MemoryRecallResult, injected: boolean) => {
    if (items.length >= MEMORY_RECALL_PROJECTION_MAX_ITEMS) return;
    const filename = normalizeMutedMemoryFilename(result.filename);
    if (!filename || seen.has(filename)) return;
    seen.add(filename);
    const trimmedDescription = result.description?.trim();
    const title = deriveMemoryTitle(filename, trimmedDescription);
    const description =
      trimmedDescription && trimmedDescription.length > 0
        ? truncateText(trimmedDescription, MEMORY_RECALL_DESCRIPTION_MAX_CHARS)
        : undefined;
    items.push({
      filename,
      title,
      injected,
      ...(description && description !== title ? { description } : {}),
      ...(result.type ? { type: result.type } : {}),
    });
  };
  // 实际入选的文件（包括屏蔽后补位的文件）优先。候选可能同名，不能覆盖已注入事实。
  for (const result of results) append(result, true);
  for (const candidate of candidates) append(candidate, false);
  return items;
}
