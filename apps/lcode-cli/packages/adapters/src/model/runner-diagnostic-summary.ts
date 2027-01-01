import type { LanguageModelUsage } from "ai";
import type { ModelUsage } from "@lcode/contracts";
import { normalizeUsage } from "./runner-normalization.js";
import { stripHtmlAndSanitizeCredentials } from "./provider-error-sanitization.js";
import { asRecord, stringProperty } from "./runner-record.js";

export interface StreamDiagnostics {
  chunkCounts: Record<string, number>;
  errorChunkCount: number;
  finishReason?: string;
  lastChunkType?: string;
  lastErrorChunk?: unknown;
  lastFinishChunk?: unknown;
  rawFinishReason?: unknown;
  reasoningDeltaChars: number;
  textDeltaChars: number;
  nonWhitespaceTextChars: number;
  toolCallCount: number;
  usage?: ModelUsage;
  rawUsage?: unknown;
  hasToolEvidence?: boolean;
  hasUnexpectedStop?: boolean;
}

export function createStreamDiagnostics(): StreamDiagnostics {
  return {
    chunkCounts: {},
    errorChunkCount: 0,
    reasoningDeltaChars: 0,
    textDeltaChars: 0,
    nonWhitespaceTextChars: 0,
    toolCallCount: 0,
  };
}

export function recordStreamChunkDiagnostic(diagnostics: StreamDiagnostics, chunk: unknown): void {
  const record = asRecord(chunk);
  const chunkType = stringProperty(record, "type") ?? typeof chunk;
  diagnostics.lastChunkType = chunkType;
  diagnostics.chunkCounts[chunkType] = (diagnostics.chunkCounts[chunkType] ?? 0) + 1;

  if (chunkType === "text-delta") {
    const text = stringProperty(record, "text") ?? "";
    diagnostics.textDeltaChars += text.length;
    diagnostics.nonWhitespaceTextChars += text.trim().length;
    return;
  }
  if (chunkType === "reasoning-delta") {
    diagnostics.reasoningDeltaChars += stringProperty(record, "text")?.length ?? 0;
    return;
  }
  if (chunkType === "tool-call") {
    diagnostics.toolCallCount += 1;
    return;
  }
  // 聚合 finish 可能是正常 stop，但早先步骤已经明确拒答或截断。
  if ((chunkType === "finish-step" || chunkType === "finish") && hasUnexpectedStop(record))
    diagnostics.hasUnexpectedStop = true;
  if (chunkType === "finish-step") {
    diagnostics.rawUsage = asRecord(record.usage)?.raw;
    // SDK 聚合 totalUsage 可能不保留单步的服务端调用计数和真实停止原因。
    diagnostics.rawFinishReason =
      record.rawFinishReason ?? asRecord(record.providerMetadata).rawFinishReason;
    if (hasServerToolEvidence(diagnostics.rawUsage)) diagnostics.hasToolEvidence = true;
  }
  if (chunkType === "finish") {
    diagnostics.finishReason = stringProperty(record, "finishReason") ?? diagnostics.finishReason;
    diagnostics.rawFinishReason =
      record.rawFinishReason ??
      asRecord(record.providerMetadata).rawFinishReason ??
      diagnostics.rawFinishReason;
    if (
      hasServerToolEvidence(asRecord(record.usage).raw) ||
      hasServerToolEvidence(asRecord(record.totalUsage).raw)
    )
      diagnostics.hasToolEvidence = true;
    diagnostics.lastFinishChunk = chunk;
    diagnostics.usage = normalizeUsage(
      (record.totalUsage ?? record.usage) as Partial<LanguageModelUsage> | undefined,
      diagnostics.rawUsage,
    );
    return;
  }
  if (chunkType === "error") {
    diagnostics.errorChunkCount += 1;
    diagnostics.lastErrorChunk = chunk;
  }
}

export function hasServerToolEvidence(raw: unknown): boolean {
  // 未上报或明确为零才当作无证据。供应商返回字符串、负数等异常计数时不能假定未执行。
  const counters = asRecord(raw).server_tool_use;
  if (counters == null) return false;
  return (
    typeof counters !== "object" ||
    Array.isArray(counters) ||
    Object.values(counters).some((value) => value !== 0)
  );
}

export function isToolOrArtifact(type: string): boolean {
  return type.startsWith("tool-") || type === "source" || type === "file";
}

export function isSafeEmptyStream({ chunkCounts, hasToolEvidence }: StreamDiagnostics): boolean {
  return (
    !hasToolEvidence &&
    !Object.keys(chunkCounts).some(isToolOrArtifact) &&
    !chunkCounts.abort &&
    !chunkCounts.error &&
    chunkCounts.finish === 1
  );
}

const STOP_LIKE_FINISH_REASONS = new Set(["stop", "end_turn", "completed"]);
export function isNormalStop(reason: string | undefined): boolean {
  return STOP_LIKE_FINISH_REASONS.has(reason?.trim().toLowerCase() ?? "");
}

const INCOMPLETE_REASONS = new Set(["other", "unknown", "error"]);
export function isIncompleteStop(reason: string | undefined, raw: unknown): boolean {
  return (
    INCOMPLETE_REASONS.has(reason?.trim().toLowerCase() ?? "") &&
    (raw == null ||
      (typeof raw === "string" &&
        (!raw.trim() || INCOMPLETE_REASONS.has(raw.trim().toLowerCase()))))
  );
}

// 未知的原始停止原因可能是供应商的拒绝或工具边界，不能仅凭归一化 stop 请求继续。
export function isExpectedRawStop(reason: unknown): boolean {
  if (reason == null) return true;
  return typeof reason === "string" && (!reason.trim() || isNormalStop(reason));
}

export function hasUnexpectedStop(step: {
  finishReason?: unknown;
  rawFinishReason?: unknown;
  providerMetadata?: unknown;
}): boolean {
  return (
    !isExpectedRawStop(step.finishReason) ||
    !isExpectedRawStop(step.rawFinishReason) ||
    !isExpectedRawStop(asRecord(step.providerMetadata).rawFinishReason)
  );
}

// 仅用于本地 SSE 汇总结果，不写入 providerMetadata、网络请求或会话历史。
export const STREAM_TOOL_EVIDENCE = Symbol("streamToolEvidence");

export function summarizeProviderBody(body: unknown): Record<string, unknown> | undefined {
  if (body === undefined) return undefined;
  if (body === null) return { type: "null" };

  if (typeof body === "string") {
    return {
      length: body.length,
      preview: stripHtmlAndSanitizeCredentials(body, 500) ?? "",
      type: "string",
    };
  }

  if (typeof body !== "object") {
    return {
      type: typeof body,
      value: summarizeScalar(body),
    };
  }

  const record = body as Record<string, unknown>;
  return {
    code: summarizeScalar(record.code),
    error: summarizeProviderError(record.error),
    keys: objectKeys(record),
    message: summarizeScalar(record.message),
    msg: summarizeScalar(record.msg),
    status: summarizeScalar(record.status),
    success: typeof record.success === "boolean" ? record.success : undefined,
    type: Array.isArray(body) ? "array" : "object",
  };
}

function summarizeProviderError(error: unknown): unknown {
  if (error === undefined || error === null || typeof error !== "object") {
    return summarizeScalar(error);
  }

  const record = error as Record<string, unknown>;
  return {
    code: summarizeScalar(record.code),
    keys: objectKeys(record),
    message: summarizeScalar(record.message),
    type: summarizeScalar(record.type),
  };
}

export function summarizeStreamChunk(chunk: unknown): Record<string, unknown> {
  const record = asRecord(chunk);
  return {
    chunkKeys: objectKeys(record),
    chunkType: stringProperty(record, "type") ?? typeof chunk,
    finishReason: summarizeScalar(record.finishReason),
    rawFinishReason: summarizeScalar(record.rawFinishReason),
  };
}

export function summarizeModelUsage(usage?: ModelUsage): Record<string, unknown> | undefined {
  if (!usage) return undefined;
  return {
    presence: Object.values(usage).some((value) => typeof value === "number")
      ? "reported"
      : "missing",
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
    serverToolUse: usage.serverToolUse,
    totalTokens: usage.totalTokens,
  };
}

export function summarizeScalar(value: unknown): unknown {
  if (typeof value === "string") {
    return stripHtmlAndSanitizeCredentials(value, 500) ?? "";
  }
  if (
    value === undefined ||
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return Array.isArray(value) ? `[array:${value.length}]` : "[object]";
}

export function objectKeys(value: unknown): string[] | undefined {
  if (!value || typeof value !== "object") return undefined;
  return Object.keys(value).slice(0, 20);
}
