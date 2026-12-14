import { createHash } from "node:crypto";
import { extname } from "node:path";
import type {
  LspBatchItemOutcome,
  LspBatchQuery,
  LspLifecycleEvent,
  LspQuery,
  LspQueryExecutionMeta,
} from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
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

const CURSOR_FREE_OPS = new Set(["diagnostics", "documentSymbol", "workspaceSymbol"]);
const RECOVERABLE_ITEM_CODES = new Set(["unsupported_operation", "invalid_position", "busy"]);

export type EvictReason = Extract<LspLifecycleEvent, { type: "evicted" }>["reason"];
export const lspUnavailableError = () =>
  new LspError(
    "unavailable",
    "No language server is available for this file. Use Outline, Grep or Read on the same target.",
  );
export const lspBusyError = () =>
  new LspError("busy", "Language servers are busy. Try again later.");
export const lspChangedError = () =>
  new LspError("source_changed", "The workspace changed during navigation. Read the file again.");

export type SingleJob = {
  kind: "single";
  request: LspQuery;
  serverId: string;
  signal: AbortSignal;
  onMeta?: (meta: LspQueryExecutionMeta) => void;
  resolve: (value: LspResult) => void;
  reject: (error: unknown) => void;
  abort: () => void;
};

export type BatchJob = {
  kind: "batch";
  request: LspBatchQuery;
  serverId: string;
  signal: AbortSignal;
  expectedGeneration: number;
  resolve: (value: BatchSlotRunResult) => void;
  reject: (error: unknown) => void;
  abort: () => void;
};

export type SlotJob = SingleJob | BatchJob;

export interface DocumentBatchExecutionResult {
  outcomes: LspBatchItemOutcome[];
  tainted: boolean;
}

export interface BatchSlotContext {
  readonly server: InstalledLspServer;
  readonly trustedRoot: string | undefined;
  readonly getGeneration: () => number;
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
  readonly disconnect: (reason: "invalidated") => Promise<void>;
}

async function validateSource(
  slot: BatchSlotContext,
  request: Pick<LspQuery, "workspaceRoot" | "filePath" | "position" | "symbolName">,
  source: Awaited<ReturnType<typeof readSource>>,
  generation: number,
  signal: AbortSignal,
) {
  const latest = await readSource(request, signal, slot.trustedRoot).catch(() => {
    signal.throwIfAborted();
    throw lspChangedError();
  });
  signal.throwIfAborted();
  if (
    generation !== slot.getGeneration() ||
    latest.uri !== source.uri ||
    latest.text !== source.text
  )
    throw lspChangedError();
}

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
  startIndex: number,
  signal: AbortSignal,
): Promise<DocumentBatchExecutionResult> {
  const { uri, text } = source;
  const languageId = server.extensions[extname(request.filePath).toLowerCase()];
  connection.notify("textDocument/didOpen", { textDocument: { uri, text, languageId, version } });
  const opened = [uri];
  const session = createOpenedDocumentSession(connection, caps, server, source, version, opened);
  const outcomes: LspBatchItemOutcome[] = [];
  let tainted = false;

  try {
    // 根因：同文件批查中若某项按序才触发推断项目，排在其前的操作看不到未打开同级文件，导致结果依赖子项顺序。
    // 修复依据：只要切片内任一操作需要无配置推断项目，即在逐项执行前统一打开一次辅助文档，消除顺序敏感性。
    if (
      request.items.slice(startIndex).some((item) => needsInferredProject(server, item.operation))
    ) {
      await ensureInferredProject(
        session,
        source,
        AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
      );
    }
    for (let i = startIndex; i < request.items.length; i++) {
      signal.throwIfAborted();
      const item = request.items[i]!;
      const isPrimary = i === 0;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]);
      try {
        const position = CURSOR_FREE_OPS.has(item.operation)
          ? { line: 0, character: 0 }
          : resolveCursorPosition(text, item.position, item.symbolName);
        const itemQuery: LspQuery = {
          operation: item.operation,
          filePath: request.filePath,
          position,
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
        outcomes.push({
          ok: true,
          result: { ...result, ...(request.includeSourceHash ? { sourceHash } : {}) },
        });
      } catch (error) {
        signal.throwIfAborted();
        if (isPrimary) throw error;
        if (error instanceof LspError && RECOVERABLE_ITEM_CODES.has(error.code)) {
          outcomes.push({ ok: false, code: error.code });
          continue;
        }
        const isTimeout =
          (error instanceof Error && error.name === "TimeoutError") ||
          (error instanceof LspError && error.code === "timeout");
        if (isTimeout) {
          outcomes.push({ ok: false, code: "timeout" });
          tainted = true;
          break;
        }
        throw error;
      }
    }
    return { outcomes, tainted };
  } finally {
    if (!connection.failure && !tainted) {
      for (const documentUri of opened.reverse()) {
        connection.notify("textDocument/didClose", { textDocument: { uri: documentUri } });
      }
    }
  }
}

export async function runSingleOnSlot(
  slot: BatchSlotContext,
  params: {
    request: LspQuery;
    serverId: string;
    signal: AbortSignal;
    onMeta?: (meta: LspQueryExecutionMeta) => void;
  },
): Promise<LspResult> {
  const { request, serverId, signal, onMeta } = params;
  const generation = slot.getGeneration();
  const source = await readSource(request, signal, slot.trustedRoot);
  if (slot.getLoadedGeneration() !== generation || slot.hasConnectionFailure()) {
    await slot.disconnect("invalidated");
  }
  let reused = slot.hasConnection();
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    if (generation !== slot.getGeneration()) throw lspChangedError();
    try {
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
      await validateSource(slot, request, source, generation, signal);
      onMeta?.({ serverId, reused: reused && attempt === 0, batchMode: "single" });
      return { ...output, sourceHash: createHash("sha256").update(source.text).digest("hex") };
    } catch (error) {
      if (
        error instanceof LspError &&
        error.code === "unsupported_operation" &&
        slot.getLoadedGeneration() === generation
      )
        throw error;
      await slot.disconnect("invalidated");
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "TimeoutError")
        throw new LspError("timeout", "Language server request timed out.");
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

export interface BatchSlotRunResult {
  outcomes: LspBatchItemOutcome[];
  meta: LspQueryExecutionMeta;
}

export async function runBatchOnSlot(
  slot: BatchSlotContext,
  params: {
    request: LspBatchQuery;
    serverId: string;
    signal: AbortSignal;
    expectedGeneration: number;
  },
): Promise<BatchSlotRunResult> {
  const { request, serverId, signal, expectedGeneration: generation } = params;
  // 根因：排队期间若槽位已被 invalidate，继续沿用最新代次执行会让旧调用方读到切换后的文件或逃逸失权校验。
  // 修复依据：入队时捕获代次，执行前与执行中均严格对齐，与单查保持一致。
  if (generation !== slot.getGeneration()) throw lspChangedError();
  const baseReadRequest = {
    workspaceRoot: request.workspaceRoot,
    filePath: request.filePath,
    position: { line: 0, character: 0 },
  };
  const source = await readSource(baseReadRequest, signal, slot.trustedRoot);
  const primary = request.items[0];
  if (primary && !CURSOR_FREE_OPS.has(primary.operation)) {
    // 与单查对齐：主查询坐标非法时在启动/复用连接前直接失败，不触发冷启动也不误拆健康连接。
    resolveCursorPosition(source.text, primary.position, primary.symbolName);
  }
  const sourceHash = createHash("sha256").update(source.text).digest("hex");
  if (slot.getLoadedGeneration() !== generation || slot.hasConnectionFailure()) {
    await slot.disconnect("invalidated");
  }
  let initiallyReused = slot.hasConnection();
  const outcomes: LspBatchItemOutcome[] = [];
  let attempt = 0;

  while (outcomes.length < request.items.length) {
    signal.throwIfAborted();
    if (generation !== slot.getGeneration()) throw lspChangedError();
    try {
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
        outcomes.length,
        signal,
      );
      outcomes.push(...batchRes.outcomes);
      if (batchRes.tainted) await slot.disconnect("invalidated");
    } catch (error) {
      if (
        error instanceof LspError &&
        (error.code === "unsupported_operation" || error.code === "invalid_position") &&
        slot.getLoadedGeneration() === generation
      )
        throw error;
      await slot.disconnect("invalidated");
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "TimeoutError")
        throw new LspError("timeout", "Language server request timed out.");
      if (
        !initiallyReused ||
        outcomes.length > 0 ||
        attempt !== 0 ||
        !(error instanceof LspError && error.code === "server_exited")
      )
        throw error;
      attempt++;
      await validateSource(slot, baseReadRequest, source, generation, signal);
    }
  }
  await validateSource(slot, baseReadRequest, source, generation, signal);
  return {
    outcomes,
    meta: { serverId, reused: initiallyReused && attempt === 0, batchMode: "shared-open" },
  };
}
