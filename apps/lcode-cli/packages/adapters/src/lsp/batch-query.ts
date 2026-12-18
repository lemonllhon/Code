import { pythonSnapshot } from "./python-snapshot.js";
import type { LspBatchItemOutcome, LspBatchQuery, LspQuery } from "@lcode/contracts";
import type { LanguageConnection } from "./connection.js";
import {
  CURSOR_FREE_OPS,
  lspBusyError,
  lspChangedError,
  lspUnavailableError,
  RECOVERABLE_ITEM_CODES,
} from "./cursor-position.js";
import { LspError, resolveCursorPosition } from "./documents.js";
import {
  ensureInferredProject,
  executeOpenedQuery,
  needsInferredProject,
  openTrackedDocumentSession,
  queryDocument,
  REQUEST_MS,
  type OpenedSource,
} from "./query-document.js";
import type { InstalledLspServer } from "./server.js";
import {
  buildBatchBaseReadRequest,
  hashSource,
  type BatchSlotContext,
  type BatchSlotRunResult,
  type DocumentBatchExecutionResult,
  type QueuedSourceCapture,
  type SingleSlotRunResult,
} from "./slot-context.js";
import { prepareSlotRun, settleSlotAttemptFailure, validateSource } from "./slot-failure.js";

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
  onItemComplete?: () => void,
): Promise<DocumentBatchExecutionResult> {
  const { text } = source;
  const session = await openTrackedDocumentSession(
    connection,
    caps,
    server,
    request.filePath,
    source,
    version,
    signal,
  );
  const { opened } = session;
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
        ...(item.offset ? { offset: item.offset } : {}),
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
      if (
        error instanceof LspError &&
        RECOVERABLE_ITEM_CODES.has(error.code) &&
        (!isPrimary || (request.items.length > 1 && error.code !== "invalid_position"))
      ) {
        entries.push({ index, outcome: { ok: false, code: error.code } });
        return true;
      }
      if (isPrimary) throw error;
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

  const runIndices = async (indices: readonly number[]) => {
    for (const index of indices) {
      const keepGoing = await runIndex(index);
      onItemComplete?.();
      if (!keepGoing) break;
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
    await runIndices(isolatedIndices);
    if (!tainted && inferredIndices.length) {
      await ensureInferredProject(
        session,
        source,
        AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
      );
      await runIndices(inferredIndices);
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
    isCallerAbort: (error: unknown) => boolean;
    preEntryWatchSeq?: number;
    expectedGeneration: number;
    queuedSource?: Promise<QueuedSourceCapture | undefined>;
  },
): Promise<SingleSlotRunResult> {
  const { request, serverId, signal } = params;
  const prepared = await prepareSlotRun(
    slot,
    request,
    params.expectedGeneration,
    params.queuedSource,
    signal,
    params.preEntryWatchSeq,
  );
  const { baselineGeneration, source, preReadAligned } = prepared;
  let { generation, softRetriesUsed } = prepared;
  let serverExitRetriesUsed = 0;
  let reused = slot.hasConnection();
  for (;;) {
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
      const python = slot.server.basedpyright && slot.server.reuse;
      const snapshot = python ? await pythonSnapshot(source.root, signal) : undefined;
      if (
        python &&
        !connection.python.prepare(snapshot, source.uri, Buffer.byteLength(source.text))
      ) {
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
      if (slot.shouldDisconnectAfterRun() || (python && !snapshot)) await slot.disconnect("closed");
      if (snapshot && snapshot !== (await pythonSnapshot(source.root, signal)))
        throw lspChangedError();
      await validateSource(slot, request, source, generation, signal);
      const sourceHash = hashSource(source.text);
      return {
        result: { ...output, sourceHash },
        meta: {
          serverId,
          reused: reused && !preReadAligned && softRetriesUsed === 0 && serverExitRetriesUsed === 0,
          batchMode: "single",
        },
        source: { uri: source.uri, root: source.root, hash: sourceHash },
        baselineGeneration,
        settledGeneration: generation,
      };
    } catch (error) {
      ({ generation, reused, softRetriesUsed, serverExitRetriesUsed } =
        await settleSlotAttemptFailure({
          slot,
          request,
          source,
          generation,
          reused,
          allowSoftRetry: true,
          allowServerExitRetry: true,
          softRetriesUsed,
          serverExitRetriesUsed,
          isCallerAbort: params.isCallerAbort,
          error,
          signal,
        }));
    }
  }
}

export async function runBatchOnSlot(
  slot: BatchSlotContext,
  params: {
    request: LspBatchQuery;
    serverId: string;
    signal: AbortSignal;
    isCallerAbort: (error: unknown) => boolean;
    preEntryWatchSeq?: number;
    expectedGeneration: number;
    queuedSource?: Promise<QueuedSourceCapture | undefined>;
  },
): Promise<BatchSlotRunResult> {
  const { request, serverId, signal } = params;
  const baseReadRequest = buildBatchBaseReadRequest(request);
  const prepared = await prepareSlotRun(
    slot,
    baseReadRequest,
    params.expectedGeneration,
    params.queuedSource,
    signal,
    params.preEntryWatchSeq,
  );
  const { baselineGeneration, source, preReadAligned } = prepared;
  let { generation, softRetriesUsed } = prepared;
  let serverExitRetriesUsed = 0;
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
  const sourceHash = hashSource(source.text);
  let initiallyReused = slot.hasConnection();
  for (;;) {
    // 每次尝试独占结果表；重试必须丢弃旧代的所有结果，不能按剩余索引拼接。
    const outcomesByIndex = Array.from<LspBatchItemOutcome | undefined>({
      length: request.items.length,
    });
    let pendingIndices = request.items.map((_, index) => index);
    let completedCount = 0;
    try {
      while (pendingIndices.length > 0) {
        signal.throwIfAborted();
        if (generation !== slot.getGeneration()) throw lspChangedError();
        const connection = await slot.ensureConnection(
          source.root,
          generation,
          serverId,
          request.workspaceIdentity,
          request.remoteSessionId,
          signal,
        );
        if (slot.server.basedpyright && !connection.python.prepare(undefined, source.uri, 0)) {
          await slot.disconnect("invalidated");
          initiallyReused = false;
          continue;
        }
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
          () => {
            // 整段返回后才计数会漏掉中途失效；只计入失效前已完成的项，迟到结果不能补齐半批。
            if (generation !== slot.getGeneration()) throw lspChangedError();
            completedCount++;
          },
        );
        for (const { index, outcome } of batchRes.entries) outcomesByIndex[index] = outcome;
        pendingIndices = pendingIndices.filter((index) => outcomesByIndex[index] === undefined);
        if (batchRes.tainted) await slot.disconnect("invalidated");
      }
      // 与单查完全对齐：将 reuse: false 退出窗口与终态 validateSource 纳入统一软重试与显式失效断连边界。
      if (slot.shouldDisconnectAfterRun() || slot.server.basedpyright)
        await slot.disconnect("closed");
      await validateSource(slot, baseReadRequest, source, generation, signal);
      return {
        outcomes: outcomesByIndex as LspBatchItemOutcome[],
        meta: {
          serverId,
          reused:
            initiallyReused &&
            !preReadAligned &&
            softRetriesUsed === 0 &&
            serverExitRetriesUsed === 0,
          batchMode: "shared-open",
        },
        source: { uri: source.uri, root: source.root, hash: sourceHash },
        baselineGeneration,
        settledGeneration: generation,
      };
    } catch (error) {
      ({
        generation,
        reused: initiallyReused,
        softRetriesUsed,
        serverExitRetriesUsed,
      } = await settleSlotAttemptFailure({
        slot,
        request: baseReadRequest,
        source,
        generation,
        reused: initiallyReused,
        allowSoftRetry: completedCount === 0 || completedCount === request.items.length,
        allowServerExitRetry: completedCount === 0,
        softRetriesUsed,
        serverExitRetriesUsed,
        isCallerAbort: params.isCallerAbort,
        error,
        signal,
      }));
    }
  }
}
