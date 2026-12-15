import {
  CoreErrorType,
  createCoreError,
  LspInputJsonSchema,
  LspInputSchema,
  type LspBatchQueryItem,
  type LspQueryExecutionMeta,
} from "@lcode/contracts";
import {
  lspResultSchema,
  lspToolResultSchema,
  type LspResult,
  type LspToolResult,
} from "@lcode/shared";
import { resolveWorkspacePath } from "../path-policy.js";
import type { ToolEntry, ToolHandler } from "../types.js";
import { attachToolExecutionTelemetry } from "./tool-perf.js";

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
    let executionMeta: LspQueryExecutionMeta | undefined;
    const onMeta = (meta: LspQueryExecutionMeta) => {
      executionMeta ??= meta;
    };
    const isCursorFree = (op: typeof params.operation) =>
      op === "diagnostics" || op === "documentSymbol" || op === "workspaceSymbol";
    const validateOne = (
      response: unknown,
      expectedOperation: typeof params.operation,
      requireHash: boolean,
      currentHash: string | undefined,
    ): { data: LspResult; nextHash: string | undefined } => {
      const result = lspResultSchema.safeParse(response);
      if (
        !result.success ||
        result.data.operation !== expectedOperation ||
        Buffer.byteLength(JSON.stringify(result.data)) > resultBytes
      )
        throw Object.assign(new Error(), { code: "malformed_response" });
      // 旧目标没有摘要，仍可独立查询，但不能把多份未知版本组合成一个快照。
      if (requireHash && !result.data.sourceHash)
        throw Object.assign(new Error(), { code: "unavailable" });
      if (currentHash && result.data.sourceHash !== currentHash)
        throw Object.assign(new Error(), { code: "source_changed" });
      const nextHash = result.data.sourceHash ?? currentHash;
      delete result.data.sourceHash;
      return { data: result.data, nextHash };
    };

    let first: LspResult;
    let extra: NonNullable<LspToolResult["additionalResults"]> = [];
    let batchMode: "single" | "shared-open" | "sequential" = "single";

    if (additional_queries.length > 0 && port.queryBatch) {
      batchMode = "shared-open";
      const allRequests = [params, ...additional_queries];
      const uniqueItems: LspBatchQueryItem[] = [];
      const indexByKey = new Map<string, number>();
      const requestIndices: number[] = [];
      for (const item of allRequests) {
        const line = item.line ?? 1;
        const explicitCharacter = item.character !== undefined;
        const character = item.character ?? 1;
        const key = JSON.stringify([
          item.operation,
          line,
          explicitCharacter ? character : null,
          item.symbol_name ?? "",
          item.query ?? "",
        ]);
        let idx = indexByKey.get(key);
        if (idx === undefined) {
          idx = uniqueItems.length;
          indexByKey.set(key, idx);
          uniqueItems.push({
            operation: item.operation,
            position: isCursorFree(item.operation)
              ? { line: 0, character: 0 }
              : { line: line - 1, character: character - 1 },
            ...(!isCursorFree(item.operation) && item.symbol_name ? { explicitCharacter } : {}),
            ...(item.query ? { query: item.query } : {}),
            ...(item.symbol_name ? { symbolName: item.symbol_name } : {}),
          });
        }
        requestIndices.push(idx);
      }
      const outcomes = await port.queryBatch(
        {
          filePath,
          includeSourceHash: true,
          workspaceRoot,
          workspaceIdentity,
          remoteSessionId,
          items: uniqueItems,
        },
        { signal, trace: context.traceContext, onMeta },
      );
      signal.throwIfAborted();
      if (!Array.isArray(outcomes) || outcomes.length !== uniqueItems.length)
        throw Object.assign(new Error(), { code: "malformed_response" });
      let sourceHash: string | undefined;
      const resolved: Array<NonNullable<LspToolResult["additionalResults"]>[number]> = [];
      for (let i = 0; i < outcomes.length; i++) {
        const outcome = outcomes[i]!;
        const op = uniqueItems[i]!.operation;
        if (outcome.ok) {
          const validated = validateOne(outcome.result, op, true, sourceHash);
          sourceHash = validated.nextHash;
          resolved.push(validated.data);
        } else {
          const code = outcome.code;
          if (
            i === 0 ||
            (code !== "unsupported_operation" &&
              code !== "invalid_position" &&
              code !== "busy" &&
              code !== "timeout")
          )
            throw Object.assign(new Error(), { code });
          resolved.push({ operation: op, error: code });
        }
      }
      const primaryResolved = resolved[requestIndices[0]!]!;
      if ("error" in primaryResolved)
        throw Object.assign(new Error(), { code: primaryResolved.error });
      first = primaryResolved;
      extra = requestIndices.slice(1).map((idx) => resolved[idx]!);
    } else {
      batchMode = additional_queries.length > 0 ? "sequential" : "single";
      const seen = new Map<string, LspResult>();
      let sourceHash: string | undefined;
      const query = async ({
        operation,
        line = 1,
        character: rawCharacter,
        symbol_name,
        query: symbolQuery,
      }: Pick<typeof params, "operation" | "line" | "character" | "symbol_name" | "query">) => {
        signal.throwIfAborted();
        const explicitCharacter = rawCharacter !== undefined;
        const character = rawCharacter ?? 1;
        const key = JSON.stringify([
          operation,
          line,
          explicitCharacter ? character : null,
          symbol_name ?? "",
          symbolQuery ?? "",
        ]);
        const cached = seen.get(key);
        if (cached) return cached;
        const response = await port.query(
          {
            operation,
            filePath,
            ...(additional_queries.length ? { includeSourceHash: true as const } : {}),
            ...(!isCursorFree(operation) && symbol_name ? { explicitCharacter } : {}),
            ...(symbolQuery ? { query: symbolQuery } : {}),
            ...(symbol_name ? { symbolName: symbol_name } : {}),
            workspaceRoot,
            workspaceIdentity,
            remoteSessionId,
            position: isCursorFree(operation)
              ? { line: 0, character: 0 }
              : { line: line - 1, character: character - 1 },
          },
          { signal, trace: context.traceContext, onMeta },
        );
        signal.throwIfAborted();
        const validated = validateOne(
          response,
          operation,
          additional_queries.length > 0,
          sourceHash,
        );
        sourceHash = validated.nextHash;
        seen.set(key, validated.data);
        return validated.data;
      };
      first = await query(params);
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
    }
    const fitted = fitResults(
      { ...first, ...(extra.length ? { additionalResults: extra } : {}) },
      resultBytes,
      resultBytes,
      compact,
    );
    return attachToolExecutionTelemetry(fitted, {
      backend: "lsp",
      detail: {
        kind: "lsp",
        lsp: {
          operation,
          queryCount: 1 + additional_queries.length,
          ...(executionMeta?.serverId ? { serverId: executionMeta.serverId } : {}),
          ...(executionMeta?.reused !== undefined ? { reused: executionMeta.reused } : {}),
          status: fitted.status,
          batchMode,
        },
      },
    });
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
  const items = [value, ...(value.additionalResults ?? [])];
  const rustIncomplete = items.some(
    (item) => !("error" in item) && item.reasons?.includes("rust_workspace_incomplete"),
  );
  const workspaceIncomplete = items.some(
    (item) => !("error" in item) && item.reasons?.includes("workspace_incomplete"),
  );
  if (!rustIncomplete && !workspaceIncomplete)
    return JSON.stringify(fitResults(value, modelBytes, 16000));
  const guidance = rustIncomplete
    ? "Rust workspace analysis is incomplete. Use Grep and Read on the same project member to verify candidates before editing. Missing hits do not prove absence. Cargo dependency downloads are managed in settings. Do not fetch dependencies or ask for download approval in chat in response to this warning."
    : "Workspace analysis or external dependencies for this language server are incomplete. Positive hits are usable, but empty or partial results do not prove absence, and unresolved import/type diagnostics may come from uncached external dependencies (such as Maven or NuGet packages) rather than project code defects. Project dependency downloads are managed in settings—do not fetch dependencies or ask for download approval in chat. Use Grep and Read on the same project member to verify callers, implementations, and references before deleting or changing signatures.";
  const reserve = JSON.stringify({ guidance }).length;
  return JSON.stringify({ ...fitResults(value, modelBytes - reserve, 16000 - reserve), guidance });
}

export const lspToolEntry: ToolEntry = {
  capability:
    "Find definitions, references, implementations, callers, type hierarchy, change impact and current diagnostics",
  metadata: {
    name: "LSP",
    description:
      "Use diagnostics or documentSymbol without a cursor, or workspaceSymbol with query and an anchor file_path. Before changing a public symbol prefer impact (references and implementations). Follow incomingCalls/outgoingCalls for callers/callees or supertypes/subtypes for inheritance, one hop at a time. Use hover for inferred types, goToDefinition/goToTypeDefinition to jump to declarations or type definitions. References include the declaration. Pass 1-based UTF-16 line+character or line+symbol_name to snap to an exact symbol on that line. Batch related queries in the same file with additional_queries; compact limits output. Positive hits are semantic evidence; empty, partial, or single-file clean diagnostics do not prove zero workspace references or repo-wide compile safety—verify with Grep and Read before deleting or changing public signatures. If unsupported, use Outline, Grep and Read on the same member.",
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
