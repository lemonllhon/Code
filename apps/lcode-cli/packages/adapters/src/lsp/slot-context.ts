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
import { LspError, readSource } from "./documents.js";
import type { InstalledLspServer } from "./server.js";

export const SLOT_LIMITS = {
  maxWaiting: 8,
  idleMs: 300_000,
  heavyIdleMs: 300_000,
  pressureCheckMs: 30_000,
  toolMs: 60_000,
  maxUnsettledCancels: 4,
} as const;

export const DETERMINISTIC_READ_ERRORS = new Set([
  "invalid_position",
  "permission_denied",
  "document_too_large",
  "invalid_document",
]);

export function enqueueSingleSlotPromise(
  queue: SlotJob[],
  params: Omit<SingleJob, "kind" | "abort" | "resolve" | "reject">,
  pump: () => void,
): Promise<SingleSlotRunResult> {
  return new Promise((resolve, reject) =>
    enqueueSingleSlotJob(queue, { ...params, resolve, reject }, pump),
  );
}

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

export function makeCallerAbortMatcher(
  stopped: AbortSignal,
  external?: AbortSignal,
): (error: unknown) => boolean {
  return (error: unknown) =>
    Boolean(external?.aborted) && !stopped.aborted && error === external?.reason;
}

export function enqueueBatchSlotPromise(
  queue: SlotJob[],
  params: Omit<BatchJob, "kind" | "abort" | "resolve" | "reject">,
  onRelease: () => void,
  deliver: (completion: BatchSlotRunResult) => LspBatchItemOutcome[],
  pump: () => void,
): Promise<LspBatchItemOutcome[]> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const release = () => {
      if (settled) return false;
      settled = true;
      onRelease();
      return true;
    };
    enqueueBatchSlotJob(
      queue,
      {
        ...params,
        resolve: (completion) => {
          if (!release()) return;
          try {
            resolve(deliver(completion));
          } catch (error) {
            reject(error);
          }
        },
        reject: (error) => {
          if (release()) reject(error);
        },
      },
      pump,
    );
  });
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
export type QueuedSourceCapture =
  | { ok: true; source: QueuedSourceSnapshot }
  | { ok: false; error: unknown };

type SlotJobBase = {
  serverId: string;
  signal: AbortSignal;
  isCallerAbort: (error: unknown) => boolean;
  preEntryWatchSeq?: number;
  reject: (error: unknown) => void;
  abort: () => void;
};

export function hashSource(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

export interface SlotCompletion {
  meta: LspQueryExecutionMeta;
  baselineGeneration: number;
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
  queuedSource?: Promise<QueuedSourceCapture | undefined>;
  resolve: (value: SingleSlotRunResult) => void;
};

export type BatchJob = SlotJobBase & {
  kind: "batch";
  request: LspBatchQuery;
  expectedGeneration: number;
  queuedSource?: Promise<QueuedSourceCapture | undefined>;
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
  readonly canAdoptPreEntryWatchInvalidation: (
    expectedGeneration: number,
    preEntryWatchSeq?: number,
  ) => boolean;
  readonly settleWatchVerifications: (signal?: AbortSignal) => Promise<void>;
  readonly getLoadedGeneration: () => number;
  readonly hasConnection: () => boolean;
  readonly hasConnectionFailure: () => boolean;
  readonly hasTooManyCancelledRequests: () => boolean;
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
): Promise<QueuedSourceCapture | undefined> | undefined {
  if (!active) return undefined;
  // 根因：此前 .catch(() => undefined) 吞掉了 invalid_position/permission_denied 等确定性读盘错误，排队期遇软失效会误报 source_changed。
  // 修复依据：保留读盘失败对象，由排队代次对齐阶段对确定性错误原样透传，仅在快照丢失或变更时返回 source_changed。
  return readSource(request, signal, trustedRoot).then(
    (source) =>
      getGeneration() === expectedGeneration ? { ok: true as const, source } : undefined,
    (error: unknown) => ({ ok: false as const, error }),
  );
}

export function isDeterministicReadError(error: unknown): boolean {
  return error instanceof LspError && DETERMINISTIC_READ_ERRORS.has(error.code);
}

export function idleDelay(server: { heavy?: boolean; basedpyright?: boolean }) {
  if (server.basedpyright) return 60000;
  return server.heavy ? SLOT_LIMITS.heavyIdleMs : SLOT_LIMITS.idleMs;
}
