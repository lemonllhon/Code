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
import { workspaceScan } from "./workspace-scan.js";
import { projectPathApi } from "../project-routing.js";
import { resolveWorkspacePath } from "../path-policy.js";
import type { ToolEntry, ToolHandler } from "../types.js";
import {
  buildDegradedPrimaryResult,
  fitResults,
  formatLspResult,
  LSP_MODEL_BYTES,
  LSP_RESULT_BYTES,
} from "./lsp-format.js";
import { attachToolExecutionTelemetry } from "./tool-perf.js";

const suggestions: Record<string, string> = {
  invalid_position: "Read the file again and check the 1-based UTF-16 position.",
  source_changed: "Read the updated file before querying again.",
  permission_denied: "Stop and check access to this workspace.",
  unavailable: "Use Outline, Grep or Read on the same project member.",
  unsupported_operation: "Use Outline or Grep on this member to find candidates.",
  server_error:
    "The language server failed on this symbol; check sibling results or fall back to Outline/Grep.",
};

type BatchItemErrorCode =
  | "unsupported_operation"
  | "invalid_position"
  | "busy"
  | "timeout"
  | "server_error";

function isIsolatableItemError(code: unknown): code is BatchItemErrorCode {
  return (
    code === "unsupported_operation" ||
    code === "invalid_position" ||
    code === "busy" ||
    code === "timeout" ||
    code === "server_error"
  );
}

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
        Buffer.byteLength(JSON.stringify(result.data)) > LSP_RESULT_BYTES
      )
        throw Object.assign(new Error(), { code: "malformed_response" });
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

    if (operation === "workspaceDiagnostics") {
      first = await workspaceScan(context, port, params, {
        operation,
        filePath,
        position: { line: 0, character: 0 },
        workspaceRoot,
        workspaceIdentity,
        remoteSessionId,
      });
    } else if (additional_queries.length > 0 && port.queryBatch) {
      batchMode = "shared-open";
      const allRequests = [params, ...additional_queries];
      const uniqueItems: LspBatchQueryItem[] = [];
      const indexByKey = new Map<string, number>();
      const requestIndices: number[] = [];
      for (const item of allRequests) {
        const line = item.line ?? 1;
        const explicitCharacter = item.character !== undefined;
        const character = item.character ?? 1;
        const offset = item.offset ?? 0;
        const key = JSON.stringify([
          item.operation,
          line,
          explicitCharacter ? character : null,
          item.symbol_name ?? "",
          item.query ?? "",
          offset,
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
            ...(offset > 0 ? { offset } : {}),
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
          if (!isIsolatableItemError(code) || (i === 0 && code === "invalid_position")) {
            throw Object.assign(new Error(), { code });
          }
          resolved.push({ operation: op, error: code });
        }
      }
      extra = requestIndices.slice(1).map((idx) => resolved[idx]!);
      const primaryResolved = resolved[requestIndices[0]!]!;
      if ("error" in primaryResolved) {
        const degraded =
          extra.some((item) => !("error" in item)) && buildDegradedPrimaryResult(params.operation);
        if (!degraded) throw Object.assign(new Error(), { code: primaryResolved.error });
        first = degraded;
      } else {
        first = primaryResolved;
      }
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
        offset = 0,
      }: Pick<
        typeof params,
        "operation" | "line" | "character" | "symbol_name" | "query" | "offset"
      >) => {
        signal.throwIfAborted();
        const explicitCharacter = rawCharacter !== undefined;
        const character = rawCharacter ?? 1;
        const key = JSON.stringify([
          operation,
          line,
          explicitCharacter ? character : null,
          symbol_name ?? "",
          symbolQuery ?? "",
          offset,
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
            ...(offset > 0 ? { offset } : {}),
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
      let primaryErrorCode: BatchItemErrorCode | undefined;
      let resolvedFirst: LspResult | undefined;
      try {
        const argument =
          params.new_name ?? params.prefix ?? params.action?.toString() ?? params.query;
        resolvedFirst = await query({ ...params, query: argument });
        if (resolvedFirst.preview) {
          const api = projectPathApi(workspaceRoot);
          for (const file of resolvedFirst.preview.files) {
            if (!(await context.allowLspRead?.(api.resolve(workspaceRoot, file.file_path))))
              throw Object.assign(new Error(), { code: "permission_denied" });
          }
          if (resolvedFirst.status === "partial") {
            delete resolvedFirst.preview.patch;
            delete resolvedFirst.preview.digest;
          }
        }
      } catch (error) {
        signal.throwIfAborted();
        const code = (error as { code?: unknown })?.code;
        if (
          additional_queries.length === 0 ||
          !isIsolatableItemError(code) ||
          code === "invalid_position"
        ) {
          throw error;
        }
        primaryErrorCode = code;
      }
      for (const next of additional_queries) {
        try {
          extra.push(await query(next));
        } catch (error) {
          signal.throwIfAborted();
          const code = (error as { code?: unknown })?.code;
          if (!isIsolatableItemError(code)) throw error;
          extra.push({ operation: next.operation, error: code });
        }
      }
      if (!resolvedFirst) {
        const degraded =
          extra.some((item) => !("error" in item)) && buildDegradedPrimaryResult(params.operation);
        if (!degraded) throw Object.assign(new Error(), { code: primaryErrorCode });
        first = degraded;
      } else {
        first = resolvedFirst;
      }
    }
    const fitted = fitResults(
      { ...first, ...(extra.length ? { additionalResults: extra } : {}) },
      LSP_RESULT_BYTES,
      LSP_RESULT_BYTES,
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

export const lspToolEntry: ToolEntry = {
  capability:
    "Find definitions, references, implementations, callers, type hierarchy, change impact and current diagnostics",
  metadata: {
    name: "LSP",
    description:
      "Use standalone signatureHelp, listMembers (optional prefix), goToDeclaration, previewRename (new_name), codeActions (omit action to list, then choose 1-based action) with exact line+character. For preview.patch, Read all targets then use ApplyPatch with exact patch and semantic {operation,file_path,line,character,query:new name or action number as string,digest:preview.digest}. Recheck diagnostics. workspaceDiagnostics scans service scope, or files (up to 20 workspace-relative paths), or falls back to impact at a supplied position. Pass baseline files and item identities from a complete scan for comparison. Use diagnostics or documentSymbol without a cursor, or workspaceSymbol with query and an anchor file_path. Before changing a public symbol prefer impact (references and implementations). Follow incomingCalls/outgoingCalls for callers/callees or supertypes/subtypes for inheritance, one hop at a time. Use hover for inferred types, goToDefinition/goToTypeDefinition to jump to declarations or type definitions. References include the declaration. Pass 1-based UTF-16 line+character or line+symbol_name to snap to an exact symbol on that line. Batch related queries in the same file with additional_queries; compact limits output; pass 0-based offset to paginate truncated results. Positive hits are semantic evidence; empty, partial, or single-file clean diagnostics do not prove zero workspace references or repo-wide compile safety—verify with Grep and Read before deleting or changing public signatures. If unsupported, use Outline, Grep and Read on the same member.",
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 60_000,
    maxOutputBytes: LSP_RESULT_BYTES,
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
    maxInlineBytes: LSP_RESULT_BYTES,
    maxModelBytes: LSP_MODEL_BYTES,
    strategy: "truncate",
    preview: { maxBytes: LSP_MODEL_BYTES, direction: "head" },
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
