import { createHash } from "node:crypto";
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
  heavyIdleMs: 300_000,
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

export function hashSource(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

export interface SlotCompletion {
  meta: LspQueryExecutionMeta;
  settledGeneration: number;
  // 复核授权可能排队，不能让每个等待者滞留整份源码。
  source: { uri: string; root?: string; hash: string };
}

export interface SingleSlotRunResult extends SlotCompletion {
  result: LspResult;
}

export type SlotFlight = {
  controller: AbortController;
  promise: Promise<SingleSlotRunResult>;
  waiters: number;
};

// 每个合并等待者都有自己的取消和交付检查，不能让一个等待者的撤销取消其余查询。
export function joinSlotFlight(
  flight: SlotFlight,
  signal: AbortSignal | undefined,
  release: () => void,
  deliver: (value: SingleSlotRunResult) => LspResult,
): Promise<LspResult> {
  flight.waiters++;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = () => {
      if (done) return false;
      done = true;
      signal?.removeEventListener("abort", abort);
      flight.waiters--;
      release();
      return true;
    };
    const abort = () => {
      if (!finish()) return;
      if (!flight.waiters) flight.controller.abort(signal?.reason);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    flight.promise.then(
      (value) => {
        if (!finish()) return;
        try {
          resolve(deliver(value));
        } catch (error) {
          reject(error);
        }
      },
      (error) => {
        if (finish()) reject(error);
      },
    );
  });
}

export interface BatchSlotRunResult extends SlotCompletion {
  outcomes: LspBatchItemOutcome[];
}

export type SingleJob = SlotJobBase & {
  kind: "single";
  request: LspQuery;
  expectedGeneration: number;
  queuedSource?: Promise<QueuedSourceSnapshot | undefined>;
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
    request.offset ?? 0,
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
  /** 软失效重试前复核工程根是否因外部新建/删除清单而改变，防止在过期 serverRoot 上盲目重试。 */
  readonly verifyServerRootUnchanged?: (filePath: string, signal: AbortSignal) => Promise<boolean>;
  readonly shouldDisconnectAfterRun: () => boolean;
  readonly disconnect: (reason: "invalidated" | "closed") => Promise<void>;
}

/** 仅复核目标文件磁盘内容与规范 URI 未变；供复用连接在依赖监视事件晚到时判断是否允许安全重试。 */
export async function assertTargetFileUnchanged(
  slot: Pick<BatchSlotContext, "trustedRoot">,
  request: Pick<
    LspQuery,
    "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
  >,
  source: QueuedSourceSnapshot | SlotCompletion["source"],
  signal: AbortSignal,
) {
  const latest = await readSource(request, signal, slot.trustedRoot).catch(() => {
    signal.throwIfAborted();
    throw lspChangedError();
  });
  signal.throwIfAborted();
  if (latest.uri !== source.uri) throw lspChangedError();
  if ("hash" in source ? hashSource(latest.text) !== source.hash : latest.text !== source.text)
    throw lspChangedError();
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

/**
 * 原子软失效对齐：await disconnect/磁盘复核/工程根复核前后均校验期间未插入显式失效，
 * 杜绝显式失效落入 await 窗口时浪费冷启或旧 serverRoot 盲目重试。
 */
export async function alignSoftGeneration(
  slot: BatchSlotContext,
  baseGeneration: number,
  request: Pick<
    LspQuery,
    "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
  >,
  source: QueuedSourceSnapshot,
  signal: AbortSignal,
  options?: { disconnectFirst?: boolean },
): Promise<number> {
  if (!slot.isOnlySoftInvalidation(baseGeneration)) throw lspChangedError();
  if (options?.disconnectFirst) await slot.disconnect("invalidated");
  signal.throwIfAborted();
  if (!slot.isOnlySoftInvalidation(baseGeneration)) throw lspChangedError();
  await assertTargetFileUnchanged(slot, request, source, signal);
  if (slot.verifyServerRootUnchanged) {
    const unchanged = await slot.verifyServerRootUnchanged(request.filePath, signal);
    signal.throwIfAborted();
    if (!unchanged) throw lspChangedError();
  }
  if (!slot.isOnlySoftInvalidation(baseGeneration)) throw lspChangedError();
  return slot.getGeneration();
}

/** 排队期间若发生失效：显式失效直接前置短路；仅软失效（dependency_watch / shell）且核实目标文件与工程根均未变时对齐新代次。 */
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
  return alignSoftGeneration(slot, expectedGeneration, request, preWaitSource, signal);
}

/** 单查与批查共用的入槽预备阶段：对齐排队代次、读取磁盘源码、吸收预读期软失效并清理错代连接。 */
export async function prepareSlotRun(
  slot: BatchSlotContext,
  request: Pick<
    LspQuery,
    "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
  >,
  expectedGeneration: number,
  queuedSource: Promise<QueuedSourceSnapshot | undefined> | undefined,
  signal: AbortSignal,
) {
  let generation = await resolveQueuedGeneration(
    slot,
    request,
    expectedGeneration,
    queuedSource,
    signal,
  );
  const source = await readSource(request, signal, slot.trustedRoot);
  let preReadAligned = false;
  if (slot.isOnlySoftInvalidation(generation)) {
    generation = await alignSoftGeneration(slot, generation, request, source, signal, {
      disconnectFirst: slot.hasConnection(),
    });
    preReadAligned = true;
  }
  if (slot.getLoadedGeneration() !== generation || slot.hasConnectionFailure()) {
    await slot.disconnect("invalidated");
  }
  return { generation, source, preReadAligned, softRetriesUsed: 0 };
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

export function idleDelay(server: { heavy?: boolean; basedpyright?: boolean }) {
  if (server.basedpyright) return 60000;
  return server.heavy ? SLOT_LIMITS.heavyIdleMs : SLOT_LIMITS.idleMs;
}
