import type {
  LspBatchItemOutcome,
  LspBatchQuery,
  LspLifecycleEvent,
  LspQuery,
  LspQueryExecutionMeta,
} from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { lspChangedError } from "./cursor-position.js";
import { readSource } from "./documents.js";
import type { InstalledLspServer } from "./server.js";

export type EvictReason = Extract<LspLifecycleEvent, { type: "evicted" }>["reason"];

type SlotJobBase = {
  serverId: string;
  signal: AbortSignal;
  reject: (error: unknown) => void;
  abort: () => void;
};

export interface SingleSlotRunResult {
  result: LspResult;
  settledGeneration: number;
}

export type SlotFlight = {
  controller: AbortController;
  promise: Promise<SingleSlotRunResult>;
  waiters: number;
};

export interface BatchSlotRunResult {
  outcomes: LspBatchItemOutcome[];
  meta: LspQueryExecutionMeta;
  settledGeneration: number;
}

export type SingleJob = SlotJobBase & {
  kind: "single";
  request: LspQuery;
  onMeta?: (meta: LspQueryExecutionMeta) => void;
  resolve: (value: SingleSlotRunResult) => void;
};

export type BatchJob = SlotJobBase & {
  kind: "batch";
  request: LspBatchQuery;
  expectedGeneration: number;
  resolve: (value: BatchSlotRunResult) => void;
};

export type SlotJob = SingleJob | BatchJob;

export function flightKey(request: LspQuery): string {
  return JSON.stringify([
    request.filePath,
    request.operation,
    request.position.line,
    request.position.character,
    request.explicitCharacter ?? null,
    request.query,
    request.symbolName,
  ]);
}

export function removeQueuedJob(queue: SlotJob[], job: SlotJob) {
  const at = queue.indexOf(job);
  if (at !== -1) queue.splice(at, 1);
}

export function buildSlotJobSignal(
  stopped: AbortSignal,
  timeoutMs: number,
  external?: AbortSignal,
) {
  const signals = [stopped, AbortSignal.timeout(timeoutMs)];
  if (external) signals.push(external);
  return AbortSignal.any(signals);
}

export interface DocumentBatchExecutionResult {
  entries: Array<{ index: number; outcome: LspBatchItemOutcome }>;
  tainted: boolean;
}

export interface BatchSlotContext {
  readonly server: InstalledLspServer;
  readonly trustedRoot: string | undefined;
  readonly getGeneration: () => number;
  readonly isOnlyDependencyWatchChange: (sinceGeneration: number) => boolean;
  readonly getLoadedGeneration: () => number;
  readonly hasConnection: () => boolean;
  readonly hasConnectionFailure: () => boolean;
  readonly getCapabilities: () => Record<string, unknown>;
  readonly nextVersion: () => number;
  readonly ensureConnection: (
    sourceRoot: string,
    generation: number,
    serverId: string,
    workspaceIdentity: string | undefined,
    remoteSessionId: string | undefined,
    signal: AbortSignal,
  ) => Promise<LanguageConnection>;
  readonly flushWatchedChanges: (
    connection: LanguageConnection,
    activeTargetUri: string,
    signal: AbortSignal,
  ) => Promise<"ok" | "restart">;
  readonly shouldDisconnectAfterRun: () => boolean;
  readonly disconnect: (reason: "invalidated" | "closed") => Promise<void>;
}

/** 仅复核目标文件磁盘内容与规范 URI 未变；供复用连接在依赖监视事件晚到时判断是否允许安全重试。 */
export async function assertTargetFileUnchanged(
  slot: BatchSlotContext,
  request: Pick<
    LspQuery,
    "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
  >,
  source: Awaited<ReturnType<typeof readSource>>,
  signal: AbortSignal,
) {
  const latest = await readSource(request, signal, slot.trustedRoot).catch(() => {
    signal.throwIfAborted();
    throw lspChangedError();
  });
  signal.throwIfAborted();
  if (latest.uri !== source.uri || latest.text !== source.text) throw lspChangedError();
}

export async function validateSource(
  slot: BatchSlotContext,
  request: Pick<
    LspQuery,
    "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
  >,
  source: Awaited<ReturnType<typeof readSource>>,
  generation: number,
  signal: AbortSignal,
) {
  await assertTargetFileUnchanged(slot, request, source, signal);
  if (generation !== slot.getGeneration()) throw lspChangedError();
}
