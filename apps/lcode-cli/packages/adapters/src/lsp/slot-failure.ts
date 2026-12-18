import type { LspQuery } from "@lcode/contracts";
import { isNonFatalSlotRequestError, lspChangedError, LspError } from "./cursor-position.js";
import { readSource } from "./documents.js";
import {
  assertTargetFileUnchanged,
  isDeterministicReadError,
  type BatchSlotContext,
  type QueuedSourceCapture,
  type QueuedSourceSnapshot,
} from "./slot-context.js";

type BaseReadRequest = Pick<
  LspQuery,
  "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
>;

/** 槽位代次与监视失效状态：统一判定软失效、入槽前监视事件吸收与结果陈旧边界。 */
export class SlotInvalidationState {
  generation = 0;
  private lastExplicitGen = 0;
  private lastDirectGen = 0;
  private lastWatchSeq = 0;

  record(
    reason: "dependency_watch" | "shell" | "explicit" = "explicit",
    watchEventSeq?: number,
  ): void {
    this.generation++;
    if (reason === "explicit") this.lastExplicitGen = this.generation;
    if (watchEventSeq === undefined) this.lastDirectGen = this.generation;
    else this.lastWatchSeq = Math.max(this.lastWatchSeq, watchEventSeq);
  }

  isOnlySoft(since: number, hasActiveWrites?: boolean): boolean {
    return this.generation > since && this.lastExplicitGen <= since && !hasActiveWrites;
  }

  /**
   * 仅当空闲槽位在查询入槽前已登记过 Windows 异步 stat 监视事件，且期间未出现任何入槽后监视事件或直接失效时，
   * 允许在 `readSource` 前吸收该批前序监视代次并冷启新连接，避免前序只读/变更竞争把新查询误判为 `source_changed`。
   */
  canAdoptPreEntryWatch(expectedGen: number, preEntryWatchSeq?: number): boolean {
    return (
      preEntryWatchSeq !== undefined &&
      this.generation > expectedGen &&
      this.lastDirectGen <= expectedGen &&
      this.lastWatchSeq <= preEntryWatchSeq
    );
  }

  isResultStale(baselineGen: number, settledGen: number): boolean {
    return settledGen !== this.generation || this.lastExplicitGen > baselineGen;
  }
}

/**
 * 原子软失效对齐：await disconnect/磁盘复核/工程根复核前后均校验期间未插入显式失效，
 * 杜绝显式失效落入 await 窗口时浪费冷启或旧 serverRoot 盲目重试。
 */
export async function alignSoftGeneration(
  slot: BatchSlotContext,
  baseGeneration: number,
  request: BaseReadRequest,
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

/** 排队期间若发生失效：显式失效直接前置短路；仅软失效且目标文件与工程根未变时对齐新代次。 */
export async function resolveQueuedGeneration(
  slot: BatchSlotContext,
  request: BaseReadRequest,
  expectedGeneration: number,
  queuedSource: Promise<QueuedSourceCapture | undefined> | undefined,
  signal: AbortSignal,
): Promise<number> {
  if (expectedGeneration === slot.getGeneration()) return expectedGeneration;
  if (!slot.isOnlySoftInvalidation(expectedGeneration)) throw lspChangedError();
  const captured = await queuedSource;
  signal.throwIfAborted();
  if (!captured) throw lspChangedError();
  if (!captured.ok) {
    if (isDeterministicReadError(captured.error)) throw captured.error;
    throw lspChangedError();
  }
  return alignSoftGeneration(slot, expectedGeneration, request, captured.source, signal);
}

/** 单查与批查共用的入槽预备阶段：等待在途监视核验、对齐排队代次、读取源码并清理错代连接。 */
export async function prepareSlotRun(
  slot: BatchSlotContext,
  request: BaseReadRequest,
  expectedGeneration: number,
  queuedSource: Promise<QueuedSourceCapture | undefined> | undefined,
  signal: AbortSignal,
  preEntryWatchSeq?: number,
) {
  await slot.settleWatchVerifications(signal);
  let baselineGeneration = expectedGeneration;
  let generation = expectedGeneration;
  if (slot.canAdoptPreEntryWatchInvalidation(expectedGeneration, preEntryWatchSeq)) {
    generation = slot.getGeneration();
    baselineGeneration = generation;
  } else {
    generation = await resolveQueuedGeneration(
      slot,
      request,
      expectedGeneration,
      queuedSource,
      signal,
    );
  }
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
  return { baselineGeneration, generation, source, preReadAligned, softRetriesUsed: 0 };
}

export async function validateSource(
  slot: BatchSlotContext,
  request: BaseReadRequest,
  source: QueuedSourceSnapshot,
  generation: number,
  signal: AbortSignal,
) {
  await slot.settleWatchVerifications(signal);
  await assertTargetFileUnchanged(slot, request, source, signal);
  if (generation !== slot.getGeneration()) throw lspChangedError();
}

export async function settleSlotAttemptFailure(params: {
  slot: BatchSlotContext;
  request: BaseReadRequest;
  source: QueuedSourceSnapshot;
  generation: number;
  reused: boolean;
  allowSoftRetry: boolean;
  allowServerExitRetry: boolean;
  softRetriesUsed: number;
  serverExitRetriesUsed: number;
  isCallerAbort: (error: unknown) => boolean;
  tainted?: boolean;
  error: unknown;
  signal: AbortSignal;
}) {
  const { slot, request, source, error, signal } = params;
  let { generation, reused } = params;
  const { softRetriesUsed, serverExitRetriesUsed } = params;
  if (
    isNonFatalSlotRequestError(
      error,
      slot.hasConnectionFailure(),
      slot.getLoadedGeneration(),
      generation,
    )
  ) {
    if (slot.shouldDisconnectAfterRun()) await slot.disconnect("closed");
    throw error;
  }
  // 根因：编辑前/后短预算诊断（4s）发出外部 AbortSignal 时，此前无条件 disconnect("invalidated") 杀死尚在预热项目的 tsserver，
  // 导致连续编辑反复冷启超时。
  // 修复依据：仅当调用方主动取消且连接已初始化完成、无传输错误、未失效、已干净关闭文档且未结算取消数低于上限时保留热连接。
  if (
    params.isCallerAbort(error) &&
    !params.tainted &&
    !slot.hasConnectionFailure() &&
    !slot.hasTooManyCancelledRequests() &&
    slot.getLoadedGeneration() === generation &&
    slot.getGeneration() === generation &&
    !slot.server.basedpyright
  ) {
    if (slot.shouldDisconnectAfterRun()) await slot.disconnect("closed");
    throw error;
  }
  const retrySoft =
    params.allowSoftRetry &&
    softRetriesUsed === 0 &&
    error instanceof LspError &&
    error.code === "source_changed" &&
    slot.isOnlySoftInvalidation(generation);
  await slot.disconnect("invalidated");
  signal.throwIfAborted();
  if (error instanceof Error && error.name === "TimeoutError")
    throw new LspError("timeout", "Language server request timed out.");
  if (retrySoft) {
    generation = await alignSoftGeneration(slot, generation, request, source, signal);
    return {
      generation,
      reused: false,
      softRetriesUsed: softRetriesUsed + 1,
      serverExitRetriesUsed,
    };
  }
  if (
    !reused ||
    !params.allowServerExitRetry ||
    serverExitRetriesUsed > 0 ||
    !(error instanceof LspError && error.code === "server_exited")
  )
    throw error;
  reused = false;
  await validateSource(slot, request, source, generation, signal);
  return { generation, reused, softRetriesUsed, serverExitRetriesUsed: serverExitRetriesUsed + 1 };
}
