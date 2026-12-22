import {
  CoreErrorType,
  OUTLINE_DEFAULT_MAX_SYMBOLS,
  OUTLINE_TOOL_NAME,
  OutlineInputJsonSchema,
  OutlineInputSchema,
  OutlineOutputJsonSchema,
  OutlineOutputSchema,
  createCoreError,
  isFileSystemPortError,
  type ModelMessageContent,
  type OutlineInput,
  type OutlineOutput,
} from "@lcode/contracts";
import { resolveToolWorkingDirectory, resolveWorkspacePath } from "../path-policy.js";
import type { ToolEntry, ToolHandler } from "../types.js";
import { extractOutlineFromText } from "./outline-extractor.js";
import { readPreparedOutline } from "./outline-preparation.js";
import { executeOutlineSymbolSearch } from "./outline-symbol-search.js";
import { attachToolExecutionTelemetry } from "./tool-perf.js";

const OUTLINE_MAX_OUTPUT_BYTES = 24_000;

const OUTLINE_DESCRIPTION = [
  "Extracts a compact AST symbol skeleton (`class`, `interface`, `type`, `function`, `method`, `struct`, `enum`, `trait`, Markdown headings) with exact 1-based `startLine`–`endLine` spans, OR searches symbol definitions across a directory/workspace.",
  "",
  "- **Single-file skeleton**: pass `file_path` to map all symbols in a large (> 250 lines) file before calling `Read` with `offset` and `limit`.",
  "- **Workspace/directory symbol search**: pass `query` (optional `file_path` directory scope, `kind`, `glob`) to jump straight to symbol definitions without noisy call-site `Grep` hits.",
  "- Read-only, zero-subprocess via `lcode-execd` VFS cache, and safe to call in parallel.",
].join("\n");

const outlineHandler: ToolHandler = async (input, context) => {
  const parsed = OutlineInputSchema.parse(input) as OutlineInput;
  context.abortSignal?.throwIfAborted();

  if (!parsed.file_path && !parsed.query && !parsed.kind) {
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      "Outline requires `file_path` (for file skeleton) or `query`/`kind` (for workspace symbol search)",
      {
        context: { toolCallId: context.toolCallId, toolName: OUTLINE_TOOL_NAME },
        recoverable: true,
      },
    );
  }

  const targetPath = parsed.file_path
    ? resolveWorkspacePath({
        inputPath: parsed.file_path,
        operation: "read",
        workingDirectory: context.workingDirectory,
        workspaceRoot: context.workspaceRoot,
      })
    : resolveToolWorkingDirectory(undefined, {
        operation: "read",
        workingDirectory: context.workingDirectory,
        workspaceRoot: context.workspaceRoot,
      });
  const maxSymbols = parsed.max_symbols ?? OUTLINE_DEFAULT_MAX_SYMBOLS;

  const isExplicitSymbolSearch =
    Boolean(parsed.query?.trim()) ||
    Boolean(parsed.kind?.trim()) ||
    Boolean(parsed.glob?.trim()) ||
    !parsed.file_path;
  if (isExplicitSymbolSearch) {
    return await executeOutlineSymbolSearch(targetPath, parsed, maxSymbols, context);
  }

  // Check if file_path was actually a directory passed without query -> run directory symbol scan!
  if (context.fileSystemPort) {
    try {
      const st = await context.fileSystemPort.stat({ path: targetPath });
      if (st.kind === "directory") {
        return await executeOutlineSymbolSearch(targetPath, parsed, maxSymbols, context);
      }
    } catch {
      // Let single-file read/outline surface the exact file error below.
    }
  }

  const filePath = targetPath;

  // Fast path: native zero-spawn outline extraction via lcode-execd VFS cache when available.
  // resolveWorkspacePath above has already enforced read permission & path-policy for filePath.
  if (context.executionPort?.extractOutline) {
    try {
      const native = await context.executionPort.extractOutline(
        {
          path: filePath,
          allowOutsideWorkspace: true,
          maxSymbols: maxSymbols + 1,
        },
        { signal: context.abortSignal },
      );
      if (native) {
        const truncated = native.symbols.length > maxSymbols;
        const symbols = truncated ? native.symbols.slice(0, maxSymbols) : native.symbols;
        return attachToolExecutionTelemetry(
          {
            filePath,
            language: native.language,
            totalLines: native.totalLines,
            symbolCount: symbols.length,
            truncated,
            symbols,
          } satisfies OutlineOutput,
          { backend: "execd-vfs" },
        );
      }
    } catch {
      // Remote proxy or unsupported ExecutionPort -> seamlessly fall back to FileSystemPort.
    }
  }

  if (!context.fileSystemPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "FileSystemPort is not configured for Outline tool",
      {
        context: { toolCallId: context.toolCallId, toolName: OUTLINE_TOOL_NAME },
        recoverable: false,
      },
    );
  }

  let readRes;
  try {
    readRes = await context.fileSystemPort.readTextFile({ path: filePath });
  } catch (error) {
    if (isFileSystemPortError(error) && error.code === "unsupported") {
      throw createCoreError(
        CoreErrorType.ToolExecutionFailed,
        `Cannot extract outline from '${filePath}' because it appears to be a binary or unsupported-encoding file.`,
        {
          cause: error,
          context: { code: "outline_unsupported_binary_file", filePath },
          recoverable: true,
        },
      );
    }
    throw error;
  }
  const extracted =
    readPreparedOutline(context.readFileState, filePath, readRes.content, maxSymbols + 1) ??
    extractOutlineFromText(readRes.content, filePath, maxSymbols + 1);
  const truncated = extracted.symbols.length > maxSymbols;
  const symbols = truncated ? extracted.symbols.slice(0, maxSymbols) : extracted.symbols;

  return attachToolExecutionTelemetry(
    {
      filePath,
      language: extracted.language,
      totalLines: extracted.totalLines,
      symbolCount: symbols.length,
      truncated,
      symbols,
    } satisfies OutlineOutput,
    { backend: "ts-fallback" },
  );
};

export function formatOutlineModelContent(output: unknown): ModelMessageContent {
  const parsed = OutlineOutputSchema.safeParse(output);
  if (!parsed.success) {
    return typeof output === "string" ? output : (JSON.stringify(output) ?? String(output));
  }
  const data = parsed.data;
  if (data.scannedFiles !== undefined || data.query !== undefined) {
    const header = `Outline Symbol Search: ${data.filePath}${data.query ? ` (query: "${data.query}")` : ""} — ${data.symbolCount} matches across ${data.scannedFiles ?? 1} scanned files${data.truncated ? " (truncated)" : ""}`;
    if (data.symbols.length === 0) {
      return `${header}\n  (no matching symbol definitions found; try a broader query or Grep for textual references)`;
    }
    const rows = data.symbols.map((sym) => {
      const span =
        sym.startLine === sym.endLine ? `L${sym.startLine}` : `L${sym.startLine}-L${sym.endLine}`;
      const loc = sym.filePath ? `${sym.filePath}:${span}` : span;
      return `  ${loc} [${sym.kind}] ${sym.name} — ${sym.signature}`;
    });
    return [
      header,
      ...rows,
      "Use Read with `file_path`, `offset`, and `limit` to inspect the exact definition range.",
    ].join("\n");
  }

  const header = `Outline: ${data.filePath} (${data.language}, ${data.totalLines} lines, ${data.symbolCount} symbols${data.truncated ? ", truncated" : ""})`;
  if (data.symbols.length === 0) {
    return `${header}\n  (no top-level symbols detected; use Read to inspect file lines directly)`;
  }
  const rows = data.symbols.map((sym) => {
    const span =
      sym.startLine === sym.endLine ? `L${sym.startLine}` : `L${sym.startLine}-L${sym.endLine}`;
    return `  ${span.padEnd(11, " ")} [${sym.kind}] ${sym.name} — ${sym.signature}`;
  });
  return [
    header,
    ...rows,
    "Use Read with `offset` and `limit` to inspect specific line ranges.",
  ].join("\n");
}

export const outlineToolEntry: ToolEntry = {
  capability: "Extract file symbol skeleton and line ranges without reading the entire file body",
  metadata: {
    name: OUTLINE_TOOL_NAME,
    description: OUTLINE_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 15_000,
    maxOutputBytes: OUTLINE_MAX_OUTPUT_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  formatModelContent: formatOutlineModelContent,
  handler: outlineHandler,
  inputSchema: OutlineInputJsonSchema,
  outputSchema: OutlineOutputJsonSchema,
  runtimeInputSchema: OutlineInputSchema,
  runtimeOutputSchema: OutlineOutputSchema,
  permission: {
    permission: "read",
    reason: "Outline reads source file structure within the workspace",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    patternSources: ["path"],
    alwaysAllowPatternSources: ["path"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: OUTLINE_MAX_OUTPUT_BYTES,
    maxModelBytes: OUTLINE_MAX_OUTPUT_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: OUTLINE_MAX_OUTPUT_BYTES,
      direction: "head",
    },
    artifact: {
      enabled: false,
      retention: "temporary",
    },
  },
  timeout: {
    defaultMs: 15_000,
    maxMs: 30_000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "Outline extraction was cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
