import { createHash } from "node:crypto";
import { extname } from "node:path";
import type {
  LspBatchItemOutcome,
  LspBatchQuery,
  LspQuery,
  LspQueryExecutionMeta,
} from "@lcode/contracts";
import type { LanguageConnection } from "./connection.js";
import { lspBusyError, lspChangedError, lspUnavailableError } from "./cursor-position.js";
import { LspError, readSource, resolveCursorPosition } from "./documents.js";
import {
  createOpenedDocumentSession,
  ensureInferredProject,
  executeOpenedQuery,
  needsInferredProject,
  queryDocument,
  REQUEST_MS,
  type OpenedSource,
} from "./query-document.js";
import type { InstalledLspServer } from "./server.js";
import {
  assertTargetFileUnchanged,
  resolveQueuedGeneration,
  validateSource,
  type BatchSlotContext,
  type BatchSlotRunResult,
  type DocumentBatchExecutionResult,
  type QueuedSourceSnapshot,
  type SingleSlotRunResult,
} from "./slot-context.js";

export { lspBusyError, lspChangedError, lspUnavailableError };
export type {
  BatchJob,
  BatchSlotContext,
  BatchSlotRunResult,
  DocumentBatchExecutionResult,
  EvictReason,
  QueuedSourceSnapshot,
  SingleJob,
  SingleSlotRunResult,
  SlotJob,
} from "./slot-context.js";

const CURSOR_FREE_OPS = new Set(["diagnostics", "documentSymbol", "workspaceSymbol"]);
const RECOVERABLE_ITEM_CODES = new Set(["unsupported_operation", "invalid_position", "busy"]);

/**
 * 根因：此前 additional_queries 在工具层逐项调用 port.query，导致同文件每项操作都重复 didOpen/didClose、
 * 递增文档版本、重复读盘哈希，甚至让 reuse: false 服务多次重启。
 * 修复依据：在同一连接上仅执行一次 didOpen 与一次 didClose，按序执行切片内全部查询，并严格保留单项错误隔离边界。
 */
export async function queryDocumentBatch(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  server: InstalledLspServer,
  request: LspBatchQuery,
  source: OpenedSource,
  sourceHash: string,
  version: number,
  pendingIndices: readonly number[],
  signal: AbortSignal,
): Promise<DocumentBatchExecutionResult> {
  const { uri, text } = source;
  const languageId = server.extensions[extname(request.filePath).toLowerCase()];
  connection.notify("textDocument/didOpen", { textDocument: { uri, text, languageId, version } });
  const opened = [uri];
  const session = createOpenedDocumentSession(connection, caps, server, source, version, opened);
  const entries: Array<{ index: number; outcome: LspBatchItemOutcome }> = [];
  let tainted = false;

  const runIndex = async (index: number): Promise<boolean> => {
    signal.throwIfAborted();
    const item = request.items[index]!;
    const isPrimary = index === 0;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]);
    try {
      const position = CURSOR_FREE_OPS.has(item.operation)
        ? { line: 0, character: 0 }
        : resolveCursorPosition(text, item.position, item.symbolName, item.explicitCharacter);
      const itemQuery: LspQuery = {
        operation: item.operation,
        filePath: request.filePath,
        position,
        ...(item.explicitCharacter !== undefined
          ? { explicitCharacter: item.explicitCharacter }
          : {}),
        ...(item.query !== undefined ? { query: item.query } : {}),
        ...(item.symbolName !== undefined ? { symbolName: item.symbolName } : {}),
        ...(request.includeSourceHash ? { includeSourceHash: true as const } : {}),
        workspaceRoot: request.workspaceRoot,
        workspaceIdentity: request.workspaceIdentity,
        remoteSessionId: request.remoteSessionId,
      };
      const result = await executeOpenedQuery(
        session,
        itemQuery,
        { ...source, position },
        deadline,
      );
      entries.push({
        index,
        outcome: {
          ok: true,
          result: { ...result, ...(request.includeSourceHash ? { sourceHash } : {}) },
        },
      });
      return true;
    } catch (error) {
      signal.throwIfAborted();
      if (isPrimary) throw error;
      if (error instanceof LspError && RECOVERABLE_ITEM_CODES.has(error.code)) {
        entries.push({ index, outcome: { ok: false, code: error.code } });
        return true;
      }
      if (
        (error instanceof Error && error.name === "TimeoutError") ||
        (error instanceof LspError && error.code === "timeout")
      ) {
        entries.push({ index, outcome: { ok: false, code: "timeout" } });
        tainted = true;
        return false;
      }
      throw error;
    }
  };

  try {
    // 根因：无配置 TypeScript 工程中，混批提前打开辅助文件会把同级脚本并入全局作用域，导致 diagnostics/hover 结果随批查组合漂移。
    // 修复依据：在同一次 didOpen 内分两阶段执行——阶段 1 先在单文档作用域跑非推断操作，阶段 2 再统一打开辅助文件跑跨文件操作并按原索引回填。
    const isolatedIndices: number[] = [];
    const inferredIndices: number[] = [];
    for (const i of pendingIndices) {
      (needsInferredProject(server, request.items[i]!.operation)
        ? inferredIndices
        : isolatedIndices
      ).push(i);
    }
    for (const index of isolatedIndices) if (!(await runIndex(index))) break;
    if (!tainted && inferredIndices.length) {
      await ensureInferredProject(
        session,
        source,
        AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
      );
      for (const index of inferredIndices) if (!(await runIndex(index))) break;
    }
    return { entries, tainted };
  } finally {
    if (!connection.failure && !tainted) {
      for (const documentUri of opened.reverse())
        connection.notify("textDocument/didClose", { textDocument: { uri: documentUri } });
    }
  }
}

export async function runSingleOnSlot(
  slot: BatchSlotContext,
  params: {
    request: LspQuery;
    serverId: string;
    signal: AbortSignal;
    expectedGeneration: number;
    queuedSource?: Promise<QueuedSourceSnapshot | undefined>;
    onMeta?: (meta: LspQueryExecutionMeta) => void;
  },
): Promise<SingleSlotRunResult> {
  const { request, serverId, signal, onMeta } = params;
  let generation = await resolveQueuedGeneration(
    slot,
    request,
    params.expectedGeneration,
    params.queuedSource,
    signal,
  );
  const hadConnection = slot.hasConnection();
  const source = await readSource(request, signal, slot.trustedRoot);
  if (hadConnection && slot.isOnlySoftInvalidation(generation)) {
    // 根因：外部改写依赖或并发非只读 Shell 结束常在首个异步 readSource 轮询时到达并递增 generation。
    // 修复依据：核实目标文件磁盘未变且无显式 invalidate 后，断开旧连接并对齐新代次，直接以冷连接读取最新依赖。
    await slot.disconnect("invalidated");
    await assertTargetFileUnchanged(slot, request, source, signal);
    generation = slot.getGeneration();
  }
  if (slot.getLoadedGeneration() !== generation || slot.hasConnectionFailure()) {
    await slot.disconnect("invalidated");
  }
  let reused = slot.hasConnection();
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      if (generation !== slot.getGeneration()) throw lspChangedError();
      const connection = await slot.ensureConnection(
        source.root,
        generation,
        serverId,
        request.workspaceIdentity,
        request.remoteSessionId,
        signal,
      );
      if ((await slot.flushWatchedChanges(connection, source.uri, signal)) === "restart") {
        await slot.disconnect("invalidated");
        reused = false;
        continue;
      }
      const output = await queryDocument(
        connection,
        slot.getCapabilities(),
        slot.server,
        request,
        source,
        slot.nextVersion(),
        signal,
      );
      // 根因：一次性服务此前先执行 validateSource 再在 finally 关闭子进程，退出窗口内的外部落盘改写会绕过终态复核。
      // 修复依据：在终态 validateSource 与 onMeta 之前先关闭一次性连接，拦截退出窗口内的磁盘修改与代次失效。
      if (slot.shouldDisconnectAfterRun()) await slot.disconnect("closed");
      await validateSource(slot, request, source, generation, signal);
      onMeta?.({ serverId, reused: reused && attempt === 0, batchMode: "single" });
      return {
        result: { ...output, sourceHash: createHash("sha256").update(source.text).digest("hex") },
        settledGeneration: generation,
      };
    } catch (error) {
      if (
        error instanceof LspError &&
        error.code === "unsupported_operation" &&
        slot.getLoadedGeneration() === generation
      )
        throw error;
      const canRetrySoftInvalidation =
        attempt === 0 &&
        error instanceof LspError &&
        error.code === "source_changed" &&
        slot.isOnlySoftInvalidation(generation);
      await slot.disconnect("invalidated");
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "TimeoutError")
        throw new LspError("timeout", "Language server request timed out.");
      if (canRetrySoftInvalidation) {
        // 根因：外部依赖监视迟到事件或并发非只读 Shell 结束（如兄弟子代理跑单测）会在查询活跃期递增 generation 触发 source_changed。
        // 修复依据：仅当复核目标文件磁盘未变且未发生显式 invalidate 时，丢弃旧连接并在新冷连接上安全重试一次。
        await assertTargetFileUnchanged(slot, request, source, signal);
        generation = slot.getGeneration();
        reused = false;
        continue;
      }
      if (
        !reused ||
        attempt !== 0 ||
        !(error instanceof LspError && error.code === "server_exited")
      )
        throw error;
      // 只读恢复也必须绑定原文件版本与实例代次，不能沿用切换后的目标。
      await validateSource(slot, request, source, generation, signal);
    }
  }
}

export async function runBatchOnSlot(
  slot: BatchSlotContext,
  params: {
    request: LspBatchQuery;
    serverId: string;
    signal: AbortSignal;
    expectedGeneration: number;
    queuedSource?: Promise<QueuedSourceSnapshot | undefined>;
  },
): Promise<BatchSlotRunResult> {
  const { request, serverId, signal } = params;
  const baseReadRequest = {
    workspaceRoot: request.workspaceRoot,
    filePath: request.filePath,
    position: { line: 0, character: 0 },
  };
  let generation = await resolveQueuedGeneration(
    slot,
    baseReadRequest,
    params.expectedGeneration,
    params.queuedSource,
    signal,
  );
  const hadConnection = slot.hasConnection();
  const source = await readSource(baseReadRequest, signal, slot.trustedRoot);
  if (hadConnection && slot.isOnlySoftInvalidation(generation)) {
    await slot.disconnect("invalidated");
    await assertTargetFileUnchanged(slot, baseReadRequest, source, signal);
    generation = slot.getGeneration();
  }
  const primary = request.items[0];
  if (primary && !CURSOR_FREE_OPS.has(primary.operation)) {
    // 与单查对齐：主查询坐标非法时在启动/复用连接前直接失败，不触发冷启动也不误拆健康连接。
    resolveCursorPosition(
      source.text,
      primary.position,
      primary.symbolName,
      primary.explicitCharacter,
    );
  }
  const sourceHash = createHash("sha256").update(source.text).digest("hex");
  if (slot.getLoadedGeneration() !== generation || slot.hasConnectionFailure()) {
    await slot.disconnect("invalidated");
  }
  let initiallyReused = slot.hasConnection();
  const outcomesByIndex = Array.from<LspBatchItemOutcome | undefined>({
    length: request.items.length,
  });
  let pendingIndices = request.items.map((_, index) => index);
  let completedCount = 0;
  let attempt = 0;

  while (pendingIndices.length > 0) {
    signal.throwIfAborted();
    try {
      if (generation !== slot.getGeneration()) throw lspChangedError();
      const connection = await slot.ensureConnection(
        source.root,
        generation,
        serverId,
        request.workspaceIdentity,
        request.remoteSessionId,
        signal,
      );
      if ((await slot.flushWatchedChanges(connection, source.uri, signal)) === "restart") {
        await slot.disconnect("invalidated");
        initiallyReused = false;
        continue;
      }
      const batchRes = await queryDocumentBatch(
        connection,
        slot.getCapabilities(),
        slot.server,
        request,
        source,
        sourceHash,
        slot.nextVersion(),
        pendingIndices,
        signal,
      );
      if (completedCount === 0 && attempt === 0 && slot.isOnlySoftInvalidation(generation)) {
        await slot.disconnect("invalidated");
        await assertTargetFileUnchanged(slot, baseReadRequest, source, signal);
        generation = slot.getGeneration();
        initiallyReused = false;
        attempt++;
        continue;
      }
      for (const { index, outcome } of batchRes.entries) {
        if (outcomesByIndex[index] === undefined) completedCount++;
        outcomesByIndex[index] = outcome;
      }
      pendingIndices = pendingIndices.filter((index) => outcomesByIndex[index] === undefined);
      if (batchRes.tainted) await slot.disconnect("invalidated");
    } catch (error) {
      if (
        error instanceof LspError &&
        (error.code === "unsupported_operation" || error.code === "invalid_position") &&
        slot.getLoadedGeneration() === generation
      )
        throw error;
      const canRetrySoftInvalidation =
        attempt === 0 &&
        error instanceof LspError &&
        error.code === "source_changed" &&
        slot.isOnlySoftInvalidation(generation);
      await slot.disconnect("invalidated");
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "TimeoutError")
        throw new LspError("timeout", "Language server request timed out.");
      if (canRetrySoftInvalidation) {
        await assertTargetFileUnchanged(slot, baseReadRequest, source, signal);
        outcomesByIndex.fill(undefined);
        pendingIndices = request.items.map((_, index) => index);
        completedCount = 0;
        generation = slot.getGeneration();
        initiallyReused = false;
        attempt++;
        continue;
      }
      if (
        !initiallyReused ||
        completedCount > 0 ||
        attempt !== 0 ||
        !(error instanceof LspError && error.code === "server_exited")
      )
        throw error;
      attempt++;
      await validateSource(slot, baseReadRequest, source, generation, signal);
    }
  }
  if (slot.shouldDisconnectAfterRun()) await slot.disconnect("closed");
  await validateSource(slot, baseReadRequest, source, generation, signal);
  return {
    outcomes: outcomesByIndex as LspBatchItemOutcome[],
    meta: { serverId, reused: initiallyReused && attempt === 0, batchMode: "shared-open" },
    settledGeneration: generation,
  };
}
