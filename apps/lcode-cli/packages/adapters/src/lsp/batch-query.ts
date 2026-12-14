import { createHash } from "node:crypto";
import { extname } from "node:path";
import type { LspBatchItemOutcome, LspBatchQuery, LspQuery } from "@lcode/contracts";
import type { LanguageConnection } from "./connection.js";
import { lspBusyError, lspChangedError, lspUnavailableError } from "./cursor-position.js";
import { LspError, resolveCursorPosition } from "./documents.js";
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
  alignSoftGeneration,
  prepareSlotRun,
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
  },
): Promise<SingleSlotRunResult> {
  const { request, serverId, signal } = params;
  let { generation, source, softRetriesUsed } = await prepareSlotRun(
    slot,
    request,
    params.expectedGeneration,
    params.queuedSource,
    signal,
  );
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
        // flushWatchedChanges 要求重建不消耗软失效或 server_exited 重试配额（与批查一致）。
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
      if (slot.shouldDisconnectAfterRun()) await slot.disconnect("closed");
      await validateSource(slot, request, source, generation, signal);
      return {
        result: { ...output, sourceHash: createHash("sha256").update(source.text).digest("hex") },
        meta: {
          serverId,
          reused: reused && softRetriesUsed === 0 && serverExitRetriesUsed === 0,
          batchMode: "single",
        },
        settledGeneration: generation,
      };
    } catch (error) {
      if (
        error instanceof LspError &&
        error.code === "unsupported_operation" &&
        slot.getLoadedGeneration() === generation
      )
        throw error;
      const canRetrySoft =
        softRetriesUsed === 0 &&
        error instanceof LspError &&
        error.code === "source_changed" &&
        slot.isOnlySoftInvalidation(generation);
      await slot.disconnect("invalidated");
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "TimeoutError")
        throw new LspError("timeout", "Language server request timed out.");
      if (canRetrySoft) {
        generation = await alignSoftGeneration(slot, generation, request, source, signal);
        softRetriesUsed++;
        reused = false;
        continue;
      }
      if (
        !reused ||
        serverExitRetriesUsed > 0 ||
        !(error instanceof LspError && error.code === "server_exited")
      )
        throw error;
      serverExitRetriesUsed++;
      reused = false;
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
  let { generation, source, softRetriesUsed } = await prepareSlotRun(
    slot,
    baseReadRequest,
    params.expectedGeneration,
    params.queuedSource,
    signal,
  );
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
  const sourceHash = createHash("sha256").update(source.text).digest("hex");
  let initiallyReused = slot.hasConnection();
  const outcomesByIndex = Array.from<LspBatchItemOutcome | undefined>({
    length: request.items.length,
  });
  let pendingIndices = request.items.map((_, index) => index);
  let completedCount = 0;

  for (;;) {
    signal.throwIfAborted();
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
        if (
          completedCount === 0 &&
          softRetriesUsed === 0 &&
          slot.isOnlySoftInvalidation(generation)
        ) {
          generation = await alignSoftGeneration(
            slot,
            generation,
            baseReadRequest,
            source,
            signal,
            {
              disconnectFirst: true,
            },
          );
          softRetriesUsed++;
          initiallyReused = false;
          continue;
        }
        for (const { index, outcome } of batchRes.entries) {
          if (outcomesByIndex[index] === undefined) completedCount++;
          outcomesByIndex[index] = outcome;
        }
        pendingIndices = pendingIndices.filter((index) => outcomesByIndex[index] === undefined);
        if (batchRes.tainted) await slot.disconnect("invalidated");
      }
      // 与单查完全对齐：将 reuse: false 退出窗口与终态 validateSource 纳入统一软重试与显式失效断连边界。
      if (slot.shouldDisconnectAfterRun()) await slot.disconnect("closed");
      await validateSource(slot, baseReadRequest, source, generation, signal);
      return {
        outcomes: outcomesByIndex as LspBatchItemOutcome[],
        meta: {
          serverId,
          reused: initiallyReused && softRetriesUsed === 0 && serverExitRetriesUsed === 0,
          batchMode: "shared-open",
        },
        settledGeneration: generation,
      };
    } catch (error) {
      if (
        error instanceof LspError &&
        (error.code === "unsupported_operation" || error.code === "invalid_position") &&
        slot.getLoadedGeneration() === generation
      )
        throw error;
      const canRetrySoft =
        completedCount === 0 &&
        softRetriesUsed === 0 &&
        error instanceof LspError &&
        error.code === "source_changed" &&
        slot.isOnlySoftInvalidation(generation);
      await slot.disconnect("invalidated");
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "TimeoutError")
        throw new LspError("timeout", "Language server request timed out.");
      if (canRetrySoft) {
        generation = await alignSoftGeneration(slot, generation, baseReadRequest, source, signal);
        outcomesByIndex.fill(undefined);
        pendingIndices = request.items.map((_, index) => index);
        completedCount = 0;
        softRetriesUsed++;
        initiallyReused = false;
        continue;
      }
      if (
        !initiallyReused ||
        completedCount > 0 ||
        serverExitRetriesUsed > 0 ||
        !(error instanceof LspError && error.code === "server_exited")
      )
        throw error;
      serverExitRetriesUsed++;
      initiallyReused = false;
      await validateSource(slot, baseReadRequest, source, generation, signal);
    }
  }
}
