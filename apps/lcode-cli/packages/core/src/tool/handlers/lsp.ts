import {
  CoreErrorType,
  createCoreError,
  LspInputJsonSchema,
  LspInputSchema,
} from "@lcode/contracts";
import { lspResultSchema, type LspResult } from "@lcode/shared";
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
  const { operation, file_path, line, character } = LspInputSchema.parse(input);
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
    const response = await context.lspPort.query(
      {
        operation,
        filePath,
        workspaceRoot,
        workspaceIdentity,
        remoteSessionId,
        position: { line: line - 1, character: character - 1 },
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
    return result.data;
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

function formatLspResult(output: unknown): string {
  const parsed = lspResultSchema.safeParse(output);
  if (!parsed.success) return typeof output === "string" ? output : "Invalid LSP result";
  const result: LspResult = parsed.data;
  // 会话投影复用模型文本。按完整位置或码点裁剪，保证回放时仍能解析同一份 JSON。
  const fits = (text: string) => text.length <= 16000 && Buffer.byteLength(text) <= modelBytes;
  const full = JSON.stringify(result);
  if (fits(full)) return full;
  result.status = "partial";
  result.truncated = true;
  if (!result.reasons?.includes("output_limit"))
    result.reasons = [...(result.reasons ?? []), "output_limit"];
  const text = result.hover ? Array.from(result.hover.text) : [];
  const locations = result.locations ?? [];
  const render = (length: number) => {
    if (result.hover)
      return JSON.stringify({
        ...result,
        hover: { ...result.hover, text: text.slice(0, length).join("") },
      });
    return JSON.stringify({
      ...result,
      locations: locations.slice(0, length),
      omitted: result.omitted + locations.length - length,
    });
  };
  let lo = 0,
    hi = result.hover ? text.length : locations.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(render(mid))) lo = mid;
    else hi = mid - 1;
  }
  return render(lo);
}

export const lspToolEntry: ToolEntry = {
  capability:
    "Resolve definitions, references, implementations and inferred types at a source position",
  metadata: {
    name: "LSP",
    description:
      "Use a target workspace language server to resolve aliases, distinguish same-named symbols, locate implementations or inspect types. Use Read to locate a 1-based UTF-16 cursor. References include the declaration. Results reflect the server's project scope. Use Read before Edit. If unavailable, use Outline, Grep and Read on the same member.",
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
  outputSchema: lspResultSchema.toJSONSchema(),
  runtimeOutputSchema: lspResultSchema,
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
