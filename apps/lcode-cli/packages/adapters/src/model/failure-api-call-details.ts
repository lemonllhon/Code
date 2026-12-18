import { APICallError } from "ai";
import {
  getApiCallErrorData,
  getApiCallResponseBody,
  getResponseHeaders,
  getStatusCode,
  unwrapRetryError,
} from "./failure-inspection.js";

const MAX_SAFE_PROVIDER_FIELD_CHARS = 1_000;
const SAFE_ALPHA_ERROR_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{1,63}$/u;
export const SAFE_PROVIDER_ERROR_CODE_PATTERN = /^(?:[A-Za-z][A-Za-z0-9_.:-]{1,63}|\d{1,6})$/u;
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:/-]{1,128}$/u;
const REQUEST_ID_HEADERS = [
  "request-id",
  "x-request-id",
  "anthropic-request-id",
  "x-amzn-requestid",
] as const;

export interface StructuredApiCallFailureDetails {
  providerErrorCode?: string;
  providerErrorMessage?: string;
  providerRequestId?: string;
}

export function isSafeProviderErrorCode(value: unknown): value is string {
  return typeof value === "string" && SAFE_PROVIDER_ERROR_CODE_PATTERN.test(value);
}

/**
 * 原因：`@ai-sdk/anthropic` 等原生 SDK 在 HTTP 400/422 时直接抛出 `APICallError`，
 * 未转换为 `ProviderBusinessError`，导致上游结构化 JSON 错误原因与错误类型在分类层被硬编码文案覆盖。
 * 修复依据：仅针对非 2xx（`statusCode >= 400`）的 `APICallError` 读取已解析 JSON 字段并做凭据脱敏与长度截断；
 * 非 JSON/HTML 响应体不回显，HTTP 200 响应不介入。
 */
export function readStructuredApiCallFailureDetails(
  error: unknown,
): StructuredApiCallFailureDetails | undefined {
  const apiError = findNon2xxApiCallError(unwrapRetryError(error));
  if (!apiError) return undefined;

  const dataRecord = asPlainRecord(getApiCallErrorData(apiError));
  const bodyRecord = asPlainRecord(getApiCallResponseBody(apiError));
  if (!dataRecord && !bodyRecord) return undefined;

  const records = [dataRecord, bodyRecord].filter(
    (entry): entry is Record<string, unknown> => entry !== undefined,
  );
  const providerErrorMessage = firstDefined(records, extractSanitizedMessage);
  const providerErrorCode = firstDefined(records, extractProviderErrorCode);
  const providerRequestId =
    firstDefined(records, extractRequestIdFromRecord) ??
    extractRequestIdFromHeaders(getResponseHeaders(apiError));

  if (!providerErrorMessage && !providerErrorCode && !providerRequestId) {
    return undefined;
  }
  return {
    ...(providerErrorCode ? { providerErrorCode } : {}),
    ...(providerErrorMessage ? { providerErrorMessage } : {}),
    ...(providerRequestId ? { providerRequestId } : {}),
  };
}

function findNon2xxApiCallError(error: unknown): APICallError | undefined {
  const seen = new WeakSet<object>();
  let current: unknown = error;
  for (let depth = 0; depth <= 6; depth += 1) {
    if (!current || typeof current !== "object" || seen.has(current)) return undefined;
    seen.add(current);
    if (APICallError.isInstance(current)) {
      const statusCode = current.statusCode ?? getStatusCode(current);
      return statusCode !== undefined && statusCode >= 400 ? current : undefined;
    }
    const record = current as { cause?: unknown; adapterError?: unknown };
    current = record.cause ?? record.adapterError;
  }
  return undefined;
}

function extractSanitizedMessage(record: Record<string, unknown>): string | undefined {
  const nestedError = asPlainRecord(record.error);
  const raw =
    nonEmptyString(nestedError?.message) ??
    nonEmptyString(nestedError?.msg) ??
    nonEmptyString(record.message) ??
    nonEmptyString(record.msg) ??
    extractDetailText(record.detail);
  return raw ? sanitizeProviderErrorMessage(raw) : undefined;
}

function extractDetailText(detail: unknown): string | undefined {
  const direct = nonEmptyString(detail);
  if (direct) return direct;
  if (!Array.isArray(detail) || detail.length === 0) return undefined;
  const first = asPlainRecord(detail[0]);
  const msg = nonEmptyString(first?.msg) ?? nonEmptyString(first?.message);
  if (!msg) return undefined;
  const loc = Array.isArray(first?.loc) ? first.loc : undefined;
  const field = loc
    ? [...loc].reverse().find((item): item is string => typeof item === "string" && item !== "body")
    : undefined;
  return field ? `${field}: ${msg}` : msg;
}

export function sanitizeProviderErrorMessage(raw: string): string | undefined {
  const collapsed = raw.replace(/\s+/gu, " ").trim();
  if (!collapsed) return undefined;
  const redacted = collapsed
    .replace(/\bBearer\s+\S+/giu, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, "[REDACTED]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu, "$1[REDACTED]@");
  return redacted.slice(0, MAX_SAFE_PROVIDER_FIELD_CHARS);
}

function extractProviderErrorCode(record: Record<string, unknown>): string | undefined {
  const nestedError = asPlainRecord(record.error);
  for (const candidate of [
    nestedError?.code,
    nestedError?.error_code,
    nestedError?.upstream_code,
    record.code,
    record.error_code,
  ]) {
    const normalized = normalizeExplicitCode(candidate);
    if (normalized) return normalized;
  }
  if (record.type === "error" || nestedError !== undefined) {
    for (const typeCandidate of [nestedError?.type, record.type]) {
      if (
        typeof typeCandidate === "string" &&
        SAFE_ALPHA_ERROR_CODE_PATTERN.test(typeCandidate.trim()) &&
        typeCandidate.trim().toLowerCase() !== "error"
      ) {
        return typeCandidate.trim();
      }
    }
  }
  return undefined;
}

function normalizeExplicitCode(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 999_999) {
    return String(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      SAFE_PROVIDER_ERROR_CODE_PATTERN.test(trimmed) &&
      trimmed.toLowerCase() !== "error"
    ) {
      return trimmed;
    }
  }
  return undefined;
}

function extractRequestIdFromRecord(record: Record<string, unknown>): string | undefined {
  const nestedError = asPlainRecord(record.error);
  for (const source of [record, nestedError]) {
    if (!source) continue;
    for (const key of ["request_id", "requestId"] as const) {
      const value = nonEmptyString(source[key]);
      if (value && SAFE_REQUEST_ID_PATTERN.test(value)) return value;
    }
  }
  return undefined;
}

function extractRequestIdFromHeaders(
  headers: Record<string, string> | undefined,
): string | undefined {
  if (!headers) return undefined;
  const entries = Object.entries(headers);
  for (const expected of REQUEST_ID_HEADERS) {
    const value = entries.find(([key]) => key.toLowerCase() === expected)?.[1]?.trim();
    if (value && SAFE_REQUEST_ID_PATTERN.test(value)) return value;
  }
  return undefined;
}

function firstDefined<T, R>(items: readonly T[], fn: (item: T) => R | undefined): R | undefined {
  for (const item of items) {
    const result = fn(item);
    if (result !== undefined) return result;
  }
  return undefined;
}

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
