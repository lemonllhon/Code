import { createHash } from "node:crypto";
import { extname } from "node:path";
import { lspResultSchema, type LspResult } from "@lcode/shared";
import { compareEditDiagnostics } from "../handlers/edit-diagnostics.js";
import { editToolEntry } from "../handlers/edit.js";
import { writeToolEntry } from "../handlers/write.js";
import { resolveWorkspacePath } from "../path-policy.js";
import type { ToolEntry, ToolExecutionContext } from "../types.js";
import { admitEditDiagnostics, type DiagnosticCall } from "./edit-diagnostic-admission.js";
import type { ToolExecuteOptions, ToolExecutorDeps } from "./types.js";
import { isRecord } from "./utils.js";

const MAX_SOURCE_LENGTH = 4_000_000;
const STANDARD_SNAPSHOT_TIMEOUT_MS = 4_000;
const INDEXED_SNAPSHOT_TIMEOUT_MS = 8_000;
const HEAVY_JVM_CLR_SNAPSHOT_TIMEOUT_MS = 12_000;
const HEAVY_JVM_CLR_EXTS = new Set([".java", ".cs"]);
const INDEXED_NATIVE_VUE_EXTS = new Set([
  ".rs",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".cxx",
  ".hh",
  ".hpp",
  ".hxx",
  ".m",
  ".mm",
  ".cu",
  ".cuh",
  ".vue",
]);
type Snapshot = NonNullable<LspResult["diagnostics"]> | "skip" | "unavailable";

/**
 * 根因：自动编辑诊断统一使用 4s 预算，Java/C#（JVM/CLR）与 Rust/C++/Vue 在冷启或大工程索引期间极易超时降级。
 * 修复依据：按目标语言服务开销分层分配快照预算（常规 4s / 原生索引与 Vue 8s / 重型 JVM 与 CLR 12s）。
 */
export function resolveSnapshotTimeoutMs(filePath: string): number {
  const ext = extname(filePath).toLowerCase();
  if (HEAVY_JVM_CLR_EXTS.has(ext)) return HEAVY_JVM_CLR_SNAPSHOT_TIMEOUT_MS;
  if (INDEXED_NATIVE_VUE_EXTS.has(ext)) return INDEXED_SNAPSHOT_TIMEOUT_MS;
  return STANDARD_SNAPSHOT_TIMEOUT_MS;
}

function sourceHash(content: string, endings?: "CRLF" | "LF") {
  // 文件端口读取时标准化换行，LSP 的摘要则基于实际磁盘文本。
  let source = content;
  if (endings) source = source.replaceAll("\r\n", "\n");
  if (endings === "CRLF") source = source.replaceAll("\n", "\r\n");
  return createHash("sha256").update(source).digest("hex");
}

async function snapshot(
  call: DiagnosticCall,
  filePath: string,
  expected: string | null,
  after: boolean,
): Promise<Snapshot> {
  const { context, deps } = call;
  const { workspaceRoot, workingDirectory, workspaceIdentity, remoteSessionId, lspPort } = context;
  if (!lspPort || context.abortSignal.aborted) return "skip";
  const timeout = new AbortController();
  const signal = AbortSignal.any([context.abortSignal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(), resolveSnapshotTimeoutMs(filePath));
  const cancelled = Promise.withResolvers<"unavailable">();
  const abort = () => cancelled.resolve("unavailable");
  signal.addEventListener("abort", abort, { once: true });
  let release: (() => void) | undefined;
  const collect = async (): Promise<Snapshot> => {
    // 写前已持有目标写锁。写后 handler 已退锁，按只读操作重新排队。
    if (after) {
      const acquired = await deps.toolOperationAdmission?.acquire({
        toolName: "LSP",
        toolInput: { operation: "diagnostics", file_path: filePath },
        readOnly: true,
        sideEffectScope: "none",
        workingDirectory,
        workspaceRoot,
        signal,
      });
      if (signal.aborted) {
        acquired?.();
        return "unavailable";
      }
      release = acquired;
    }
    const admission = await admitEditDiagnostics(call, filePath, signal);
    if (admission === "skip") return "skip";
    if (admission === "explicit") return "unavailable";
    if (expected === null) return [];
    signal.throwIfAborted();
    const value = await lspPort.query(
      {
        operation: "diagnostics",
        filePath,
        position: { line: 0, character: 0 },
        workspaceRoot,
        workspaceIdentity,
        remoteSessionId,
      },
      { signal, trace: context.traceContext },
    );
    signal.throwIfAborted();
    const result = lspResultSchema.parse(value);
    if (
      result.operation !== "diagnostics" ||
      result.status === "partial" ||
      result.sourceHash !== expected ||
      !result.diagnostics
    )
      return "unavailable";
    return result.diagnostics;
  };
  try {
    return await Promise.race([collect(), cancelled.promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    release?.();
  }
}

export function prepareEditFeedback(
  deps: ToolExecutorDeps,
  context: ToolExecutionContext,
  options: ToolExecuteOptions | undefined,
  entry: ToolEntry,
  executionInput: unknown,
) {
  const toolName = entry.metadata.name;
  if (
    !(
      (toolName === "Edit" && entry.handler === editToolEntry.handler) ||
      (toolName === "Write" && entry.handler === writeToolEntry.handler)
    ) ||
    !context.lspPort ||
    !deps.registry.has("LSP") ||
    !deps.registry.has("Read") ||
    !isRecord(executionInput)
  )
    return;
  const call: DiagnosticCall = { deps, context, options, toolName, executionInput };
  let before: Snapshot = "skip";
  let target: string | undefined;
  let nextHash: string;
  context.prepareEditDiagnostics = async (path, original, next, endings) => {
    try {
      if (
        typeof executionInput.file_path !== "string" ||
        target ||
        (original?.length ?? 0) > MAX_SOURCE_LENGTH ||
        next.length > MAX_SOURCE_LENGTH ||
        path !==
          resolveWorkspacePath({
            ...context,
            inputPath: executionInput.file_path,
            operation: "read",
          })
      )
        return;
      target = path;
      before = await snapshot(
        call,
        path,
        original === null ? null : sourceHash(original, endings),
        false,
      );
      if (Array.isArray(before)) nextHash = sourceHash(next, endings);
    } catch {
      before = "unavailable";
    }
  };
  return async (output: unknown, committedPath?: string) => {
    if (!target || target !== committedPath || before === "skip" || !isRecord(output)) return;
    // 仅追加字段，保留 handler 附在原对象上的非枚举性能元数据。
    try {
      const after = Array.isArray(before)
        ? await snapshot(call, target, nextHash, true)
        : "unavailable";
      if (after === "skip") return;
      output.diagnostics =
        Array.isArray(before) && Array.isArray(after)
          ? compareEditDiagnostics(before, after)
          : { status: "unavailable" };
    } catch {
      output.diagnostics = { status: "unavailable" };
    }
  };
}
