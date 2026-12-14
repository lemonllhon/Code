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

export const SLOT_LIMITS = {
  maxWaiting: 8,
  idleMs: 300_000,
  heavyIdleMs: 120_000,
  pressureCheckMs: 30_000,
  toolMs: 60_000,
} as const;

export function enqueueSingleSlotJob(
  queue: SlotJob[],
  params: Omit<SingleJob, "kind" | "abort">,
  pump: () => void,
): void {
  const job: SingleJob = {
    kind: "single",
    ...params,
    abort: () => {
      removeQueuedJob(queue, job);
      params.reject(params.signal.reason);
    },
  };
  pushSlotJob(queue, job, pump);
}

export function enqueueBatchSlotJob(
  queue: SlotJob[],
  params: Omit<BatchJob, "kind" | "abort">,
  pump: () => void,
): void {
  const job: BatchJob = {
    kind: "batch",
    ...params,
    abort: () => {
      removeQueuedJob(queue, job);
      params.reject(params.signal.reason);
    },
  };
  pushSlotJob(queue, job, pump);
}

export function pushSlotJob(queue: SlotJob[], job: SlotJob, pump: () => void): void {
  job.signal.addEventListener("abort", job.abort, { once: true });
  queue.push(job);
  pump();
}

export function buildBatchBaseReadRequest(
  request: Pick<LspBatchQuery, "workspaceRoot" | "filePath">,
) {
  return {
    workspaceRoot: request.workspaceRoot,
    filePath: request.filePath,
    position: { line: 0, character: 0 },
  };
}

export type EvictReason = Extract<LspLifecycleEvent, { type: "evicted" }>["reason"];
export type QueuedSourceSnapshot = Awaited<ReturnType<typeof readSource>>;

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
  expectedGeneration: number;
  queuedSource?: Promise<QueuedSourceSnapshot | undefined>;
  onMeta?: (meta: LspQueryExecutionMeta) => void;
  resolve: (value: SingleSlotRunResult) => void;
};

export type BatchJob = SlotJobBase & {
  kind: "batch";
  request: LspBatchQuery;
  expectedGeneration: number;
  queuedSource?: Promise<QueuedSourceSnapshot | undefined>;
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
  readonly isOnlySoftInvalidation: (sinceGeneration: number) => boolean;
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

export function captureQueuedSourceSnapshot(
  active: boolean,
  request: Pick<
    LspQuery,
    "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
  >,
  expectedGeneration: number,
  getGeneration: () => number,
  trustedRoot: string | undefined,
  signal: AbortSignal,
): Promise<QueuedSourceSnapshot | undefined> | undefined {
  if (!active) return undefined;
  // 仅在排队等待在途任务时抓取入队前目标文件快照；若读盘完成时代次已变化则保守丢弃，防止误把改盘后的新正文当成基线。
  return readSource(request, signal, trustedRoot)
    .then((source) => (getGeneration() === expectedGeneration ? source : undefined))
    .catch(() => undefined);
}

/** 排队期间若发生失效：显式失效直接前置短路；仅软失效（dependency_watch / shell）且核实入队前目标文件字节未变时对齐新代次。 */
export async function resolveQueuedGeneration(
  slot: BatchSlotContext,
  request: Pick<
    LspQuery,
    "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
  >,
  expectedGeneration: number,
  queuedSource: Promise<QueuedSourceSnapshot | undefined> | undefined,
  signal: AbortSignal,
): Promise<number> {
  if (expectedGeneration === slot.getGeneration()) return expectedGeneration;
  if (!slot.isOnlySoftInvalidation(expectedGeneration)) throw lspChangedError();
  const preWaitSource = await queuedSource;
  signal.throwIfAborted();
  if (!preWaitSource) throw lspChangedError();
  await assertTargetFileUnchanged(slot, request, preWaitSource, signal);
  return slot.getGeneration();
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
