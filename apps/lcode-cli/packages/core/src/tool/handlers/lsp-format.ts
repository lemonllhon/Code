import { judgmentGuidance, type LspGuidanceContext } from "./lsp-guidance.js";
import {
  lspResultSchema,
  lspToolResultSchema,
  type LspOperation,
  type LspResult,
  type LspToolResult,
} from "@lcode/shared";

export const LSP_MODEL_BYTES = 20 * 1024;
export const LSP_RESULT_BYTES = 64 * 1024;

const compactRows = 12;
const compactChars = 1024;

const isolatedErrors = [
  "unsupported_operation",
  "invalid_position",
  "busy",
  "timeout",
  "server_error",
] as const;
export function isIsolatableItemError(code: unknown): code is (typeof isolatedErrors)[number] {
  return isolatedErrors.some((value) => value === code);
}

export function buildDegradedPrimaryResult(
  operation: LspOperation,
  code?: string,
): LspResult | undefined {
  if (operation === "diagnostics") return undefined;
  // 超时、忙碌与服务异常只能证明本次查询失败，不能推断服务不支持该能力。
  return {
    operation,
    status: "partial",
    ...(operation === "hover" ? { hover: null } : { locations: [] }),
    truncated: false,
    omitted: 0,
    ...(code === "unsupported_operation" ? { reasons: ["unsupported" as const] } : {}),
  };
}

export function fitOne(
  result: LspResult,
  bytes: number,
  chars: number,
  compact: boolean,
): LspResult {
  const fits = (item: LspResult) => {
    const text = JSON.stringify(item);
    return text.length <= chars && Buffer.byteLength(text) <= bytes;
  };
  if (result.preview) {
    if (fits(result)) return result;
    return {
      ...result,
      status: "partial",
      preview: { text: "Preview exceeds output limit", files: [] },
      truncated: true,
      reasons: [...new Set([...(result.reasons ?? []), "output_limit" as const])],
    };
  }
  if (result.workspace) {
    const source = result.workspace;
    if ((!compact || source.items.length <= compactRows) && fits(result)) return result;
    // 原先每删一行就序列化整份报告。按文件在前、诊断在后的顺序二分，保留相同的裁剪优先级。
    const render = (length: number): LspResult => {
      const count = Math.max(0, length - source.files.length);
      const workspace = {
        ...source,
        files: source.files.slice(0, length),
        items: source.items.slice(0, count),
      };
      delete workspace.comparison;
      return {
        ...result,
        workspace,
        status: "partial",
        truncated: true,
        omitted: result.omitted + source.items.length - count,
        reasons: [...new Set([...(result.reasons ?? []), "output_limit" as const])],
      };
    };
    let low = 0;
    let high =
      source.files.length +
      (compact ? Math.min(compactRows, source.items.length) : source.items.length);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (fits(render(mid))) low = mid;
      else high = mid - 1;
    }
    return render(low);
  }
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

export function fitResults(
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

// 只依据交付窗口判定强度。路径或服务名本身不能证明工程覆盖完整。
function modelEvidence(value: LspToolResult, context?: LspGuidanceContext) {
  return [value, ...(value.additionalResults ?? [])].map((item, index) => {
    const linked =
      context?.linked?.[index] ||
      ("locations" in item && item.locations?.some((loc) => loc.kind?.startsWith("link.")));
    const origin = linked ? "text-link" : context?.tailwind ? "tailwind" : "server";
    if ("error" in item || (index === 0 && context?.primaryErrorCode))
      return { level: "U", source: "failure", coverage: "unknown", requiresVerification: true };
    const partial =
      item.status === "partial" ||
      item.truncated ||
      item.omitted > 0 ||
      linked ||
      !!context?.offsets[index];
    const coverage = partial ? "partial" : item.workspace ? "listed-files" : "query";
    const visible =
      item.locations?.length ||
      item.hover?.text ||
      item.diagnostics?.length ||
      item.workspace?.items.length ||
      item.preview?.text;
    if (
      !partial &&
      item.workspace?.comparison &&
      item.workspace.files.length &&
      item.workspace.scope !== "impact"
    )
      return { level: "A", source: "verified-delta", coverage, requiresVerification: false };
    if (!visible) return { level: "U", source: origin, coverage, requiresVerification: true };
    if (linked) return { level: "D", source: origin, coverage, requiresVerification: true };
    const style = item.locations?.some((loc) => /\.(css|scss|less|vue)$/i.test(loc.file_path));
    const candidate =
      context?.tailwind ||
      context?.vue ||
      context?.stylesheet ||
      style ||
      item.operation === "workspaceSymbol" ||
      item.operation === "listMembers";
    return { level: candidate ? "C" : "B", source: origin, coverage, requiresVerification: true };
  });
}
// 固定保留 ASCII 提示和 JSON 外壳，基线判断与模型实际收到的窗口保持一致。
export function fitForModel(result: LspToolResult, compact = false) {
  // 单项编辑预览不可分页，完整时只扣除实际提示，以免额外丢失可用补丁。
  if (result.preview && !result.additionalResults && result.status === "ok") {
    const text = JSON.stringify({
      ...result,
      evidence: modelEvidence(result),
      guidance: judgmentGuidance(result),
    });
    if (text.length <= 16000 && Buffer.byteLength(text) <= LSP_MODEL_BYTES) return result;
  }
  const reserve = 1800 + 120 * (1 + (result.additionalResults?.length ?? 0));
  return fitResults(result, LSP_MODEL_BYTES - reserve, 16000 - reserve, compact);
}

// 格式化器只接收输出。随本次结果传递最小请求信息，避免序列化到端口、日志或历史。
const guidanceContext = Symbol("lspGuidanceContext");
export function attachLspGuidanceContext(result: LspToolResult, context: LspGuidanceContext) {
  Object.defineProperty(result, guidanceContext, { value: context, configurable: true });
}

export function formatLspResult(output: unknown): string {
  const parsed = lspToolResultSchema.safeParse(output);
  if (!parsed.success) return typeof output === "string" ? output : "Invalid LSP result";
  const value = fitForModel(parsed.data);
  const context = (output as { [guidanceContext]?: LspGuidanceContext })[guidanceContext];
  const guidance = judgmentGuidance(value, context);
  return JSON.stringify({
    ...value,
    evidence: modelEvidence(value, context),
    ...(guidance ? { guidance } : {}),
  });
}

export const validateOne = (
  response: unknown,
  expectedOperation: LspOperation,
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
