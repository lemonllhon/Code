import {
  CoreErrorType,
  createCoreError,
  LspInputJsonSchema,
  LspInputSchema,
} from "@lcode/contracts";
import {
  lspResultSchema,
  lspToolResultSchema,
  type LspResult,
  type LspToolResult,
} from "@lcode/shared";
import { resolveWorkspacePath } from "../path-policy.js";
import type { ToolEntry, ToolHandler } from "../types.js";

const modelBytes = 20 * 1024;
const resultBytes = 64 * 1024;
const suggestions: Record<string, string> = {
  invalid_position: "Read the file again and check the 1-based UTF-16 position.",
  source_changed: "Read the updated file before querying again.",
  permission_denied: "Stop and check access to this workspace.",
  unavailable: "Use Outline, Grep or Read on the same project member.",
  unsupported_operation: "Use Outline or Grep on this member to find candidates.",
};

const lspHandler: ToolHandler = async (input, context) => {
  const params = LspInputSchema.parse(input);
  const { operation, file_path, additional_queries = [], compact } = params;
  const {
    workingDirectory,
    workspaceRoot,
    workspaceIdentity,
    remoteSessionId,
    abortSignal: signal,
  } = context;
  const filePath = resolveWorkspacePath({
    inputPath: file_path,
    workingDirectory,
    workspaceRoot,
    operation: "read",
  });
  try {
    signal.throwIfAborted();
    if (!context.lspPort) throw Object.assign(new Error(), { code: "unavailable" });
    const port = context.lspPort;
    const seen = new Map<string, LspResult>();
    let sourceHash: string | undefined;
    const query = async ({
      operation,
      line = 1,
      character = 1,
      symbol_name,
      query: symbolQuery,
    }: Pick<typeof params, "operation" | "line" | "character" | "symbol_name" | "query">) => {
      signal.throwIfAborted();
      const cursorFree =
        operation === "diagnostics" ||
        operation === "documentSymbol" ||
        operation === "workspaceSymbol";
      const key = JSON.stringify([operation, line, character, symbol_name ?? "", symbolQuery ?? ""]);
      const cached = seen.get(key);
      if (cached) return cached;
      const response = await port.query(
        {
          operation,
          filePath,
          ...(additional_queries.length ? { includeSourceHash: true as const } : {}),
          ...(symbolQuery ? { query: symbolQuery } : {}),
          ...(symbol_name ? { symbolName: symbol_name } : {}),
          workspaceRoot,
          workspaceIdentity,
          remoteSessionId,
          position: cursorFree
            ? { line: 0, character: 0 }
            : { line: line - 1, character: character - 1 },
        },
        { signal, trace: context.traceContext },
      );
      signal.throwIfAborted();
      const result = lspResultSchema.safeParse(response);
      if (
        !result.success ||
        result.data.operation !== operation ||
        Buffer.byteLength(JSON.stringify(result.data)) > resultBytes
      )
        throw Object.assign(new Error(), { code: "malformed_response" });
      // 旧目标没有摘要，仍可独立查询，但不能把多份未知版本组合成一个快照。
      if (additional_queries.length && !result.data.sourceHash)
        throw Object.assign(new Error(), { code: "unavailable" });
      if (sourceHash && result.data.sourceHash !== sourceHash)
        throw Object.assign(new Error(), { code: "source_changed" });
      sourceHash = result.data.sourceHash;
      delete result.data.sourceHash;
      seen.set(key, result.data);
      return result.data;
    };
    const first = await query(params);
    const extra: NonNullable<LspToolResult["additionalResults"]> = [];
    for (const next of additional_queries) {
      try {
        extra.push(await query(next));
      } catch (error) {
        signal.throwIfAborted();
        const code = (error as { code?: unknown })?.code;
        if (
          code !== "unsupported_operation" &&
          code !== "invalid_position" &&
          code !== "busy" &&
          code !== "timeout"
        )
          throw error;
        extra.push({ operation: next.operation, error: code });
      }
    }
    return fitResults(
      { ...first, ...(extra.length ? { additionalResults: extra } : {}) },
      resultBytes,
      resultBytes,
      compact,
    );
  } catch (error) {
    const failure = error as { code?: unknown };
    const cancelled = signal.aborted || failure?.code === "cancelled";
    const code = cancelled
      ? "cancelled"
      : typeof failure?.code === "string" && /^[a-z_]{1,48}$/.test(failure.code)
        ? failure.code
        : "protocol_error";
    const hint =
      suggestions[code] ??
      (cancelled ? "Query cancelled." : "Check the target language server and the file position.");
    throw createCoreError(
      cancelled ? CoreErrorType.ToolCancelled : CoreErrorType.ToolExecutionFailed,
      "LSP " + code + ". " + hint,
      {
        context: { toolCallId: context.toolCallId, toolName: "LSP", code, operation },
        recoverable: code !== "permission_denied",
      },
    );
  }
};

const compactRows = 12;
const compactChars = 1024;
function fitOne(result: LspResult, bytes: number, chars: number, compact: boolean): LspResult {
  const fits = (item: LspResult) => {
    const text = JSON.stringify(item);
    return text.length <= chars && Buffer.byteLength(text) <= bytes;
  };
  const count = result.diagnostics?.length ?? result.locations?.length ?? 0;
  if (
    (!compact || (count <= compactRows && (result.hover?.text.length ?? 0) <= compactChars)) &&
    fits(result)
  )
    return result;
  const text = result.hover ? Array.from(result.hover.text) : [];
  const reasons = new Set(result.reasons);
  reasons.add("output_limit");
  const render = (length: number): LspResult => ({
    ...result,
    status: "partial",
    truncated: true,
    reasons: [...reasons],
    omitted: result.omitted + (result.hover ? 0 : count - length),
    ...(result.hover
      ? { hover: { ...result.hover, text: text.slice(0, length).join("") } }
      : result.diagnostics
        ? { diagnostics: result.diagnostics.slice(0, length) }
        : { locations: result.locations?.slice(0, length) }),
  });
  let lo = 0,
    hi = result.hover ? text.length : count;
  if (compact) hi = Math.min(hi, result.hover ? compactChars : compactRows);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(render(mid))) lo = mid;
    else hi = mid - 1;
  }
  return render(lo);
}

function fitResults(
  { additionalResults, ...first }: LspToolResult,
  bytes: number,
  chars: number,
  compact = false,
): LspToolResult {
  if (!additionalResults) return fitOne(first, bytes, chars, compact);
  // 为每项保留独立预算，避免首个长悬停挤掉后续结果及其错误。
  const count = additionalResults.length + 1;
  const envelope = 64;
  const fit = (item: LspResult) =>
    fitOne(item, (bytes - envelope) / count, (chars - envelope) / count, compact);
  return {
    ...fit(first),
    additionalResults: additionalResults.map((item) => ("error" in item ? item : fit(item))),
  };
}

function formatLspResult(output: unknown): string {
  const parsed = lspToolResultSchema.safeParse(output);
  if (!parsed.success) return typeof output === "string" ? output : "Invalid LSP result";
  const value = parsed.data;
  const incomplete = [value, ...(value.additionalResults ?? [])].some(
    (item) => !("error" in item) && item.reasons?.includes("rust_workspace_incomplete"),
  );
  if (!incomplete) return JSON.stringify(fitResults(value, modelBytes, 16000));
  const guidance =
    "Rust workspace analysis is incomplete. Use Grep and Read on the same project member to verify candidates before editing. Missing hits do not prove absence. Cargo dependency downloads are managed in settings. Do not fetch dependencies or ask for download approval in chat in response to this warning.";
  const reserve = JSON.stringify({ guidance }).length;
  return JSON.stringify({ ...fitResults(value, modelBytes - reserve, 16000 - reserve), guidance });
}

export const lspToolEntry: ToolEntry = {
  capability:
    "Find definitions, references, implementations, callers, type hierarchy, change impact and current diagnostics",
  metadata: {
    name: "LSP",
    description:
      "Use diagnostics or documentSymbol without a cursor, or workspaceSymbol with query and an anchor file_path. Before changing a public symbol prefer impact (references and implementations). Follow incomingCalls/outgoingCalls for callers/callees or supertypes/subtypes for inheritance, one hop at a time. Use hover for inferred types, goToDefinition/goToTypeDefinition to jump to declarations or type definitions. References include the declaration. Pass 1-based UTF-16 line+character or line+symbol_name to snap to a symbol on that line. Batch related queries in the same file with additional_queries; compact limits output. Partial results are not exhaustive. If unsupported, use Outline, Grep and Read on the same member.",
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 60_000,
    maxOutputBytes: resultBytes,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: lspHandler,
  formatModelContent: formatLspResult,
  inputSchema: LspInputJsonSchema,
  runtimeInputSchema: LspInputSchema,
  outputSchema: lspToolResultSchema.toJSONSchema(),
  runtimeOutputSchema: lspToolResultSchema,
  permission: {
    permission: "read",
    reason: "Query symbols in a trusted workspace",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    patternSources: ["path"],
    alwaysAllowPatternSources: ["path"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: resultBytes,
    maxModelBytes: modelBytes,
    strategy: "truncate",
    preview: { maxBytes: modelBytes, direction: "head" },
    artifact: { enabled: false, retention: "temporary" },
  },
  timeout: { defaultMs: 60_000, maxMs: 60_000, allowCallOverride: false },
  cancellation: { supported: true, cleanup: "none", userVisibleMessage: "LSP query cancelled" },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
