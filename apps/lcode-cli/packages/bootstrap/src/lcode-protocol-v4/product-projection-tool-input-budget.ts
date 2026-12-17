// V4 ToolCallRow 工具输入投影有界化纯函数。
// 原因：单个大 Write/Edit 工具在 V4 投影中同时保存 input 与 JSON 字符串 inputText，
// 连续多轮大文件写入可在 60 行尾窗内突破 16MiB 逻辑帧上限导致投影持续拒收事件。
// 修复依据：在不改动持久化 transcript 与工具真实执行参数的前提下，对超限工具输入执行
// 确定性有界裁剪并脱离 V8 SlicedString，保证在线流式与冷恢复逐字段一致。
import { unpinV8SlicedString } from "@lcode/core";
import { PROTOCOL_V4_LIMITS } from "@lcode/shared/lcode-protocol-v4";
import { stringifyToolInput } from "./product-projection-tool-payloads.js";

const SHORT_FIELD_PRESERVE_BYTES = 2 * 1024;
const SUMMARY_FIELD_MAX_BYTES = 512;
const MIN_STRING_TRUNCATE_BYTES = 128;
const SUMMARY_METADATA_KEYS = [
  "file_path",
  "filePath",
  "path",
  "target_file",
  "command",
  "description",
  "plan",
  "url",
  "pattern",
  "query",
  "tool",
  "action",
] as const;

export interface BoundedProjectedToolInput {
  input: unknown;
  inputText: string;
}

/** 按 UTF-8 字节预算安全截断字符串前缀，避免切碎 UTF-16 代理对或钉住大母串。 */
function slicePrefixUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let low = 0;
  let high = Math.min(text.length, maxBytes);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  let end = low;
  // 避免把高代理项留在末尾造成非法 UTF-16。
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return unpinV8SlicedString(text.slice(0, end), text.length);
}

/** 按 UTF-8 字节预算安全截断字符串后缀，避免切碎 UTF-16 代理对或钉住大母串。 */
function sliceSuffixUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let low = Math.max(0, text.length - maxBytes);
  let high = text.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (Buffer.byteLength(text.slice(mid), "utf8") <= maxBytes) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  let start = high;
  // 避免把低代理项留在开头造成非法 UTF-16。
  if (start > 0 && start < text.length) {
    const code = text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  }
  return unpinV8SlicedString(text.slice(start), text.length);
}

function truncateStringHeadTailUtf8(text: string, maxBytes: number): string {
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= maxBytes) return text;
  const marker = `\n… [truncated ${totalBytes} bytes in projection] …\n`;
  const markerBytes = Buffer.byteLength(marker, "utf8");
  if (maxBytes <= markerBytes + 16) {
    return slicePrefixUtf8(text, Math.max(0, maxBytes));
  }
  const available = maxBytes - markerBytes;
  const headBytes = Math.floor(available * 0.65);
  const tailBytes = available - headBytes;
  return `${slicePrefixUtf8(text, headBytes)}${marker}${sliceSuffixUtf8(text, tailBytes)}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundValueForProjection(value: unknown, budgetBytes: number, depth: number): unknown {
  if (typeof value === "string") {
    return truncateStringHeadTailUtf8(value, Math.max(MIN_STRING_TRUNCATE_BYTES, budgetBytes));
  }
  if (value === null || typeof value !== "object") return value;
  if (depth >= 5) {
    const serialized = stringifyToolInput(value);
    return Buffer.byteLength(serialized, "utf8") <= budgetBytes
      ? value
      : truncateStringHeadTailUtf8(serialized, Math.max(MIN_STRING_TRUNCATE_BYTES, budgetBytes));
  }
  if (Array.isArray(value)) {
    const result: unknown[] = [];
    let usedBytes = 2;
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index];
      const remaining = budgetBytes - usedBytes;
      if (remaining < MIN_STRING_TRUNCATE_BYTES + 48) {
        result.push(`… [${value.length - index} items truncated in projection]`);
        break;
      }
      const perItemBudget = Math.max(
        MIN_STRING_TRUNCATE_BYTES,
        Math.floor(remaining / Math.min(value.length - index, 8)),
      );
      const boundedItem = boundValueForProjection(item, perItemBudget, depth + 1);
      const itemBytes = Buffer.byteLength(stringifyToolInput(boundedItem), "utf8") + 1;
      if (usedBytes + itemBytes > budgetBytes && result.length > 0) {
        result.push(`… [${value.length - index} items truncated in projection]`);
        break;
      }
      result.push(boundedItem);
      usedBytes += itemBytes;
    }
    return result;
  }
  if (!isPlainRecord(value)) return value;

  const entries = Object.entries(value);
  const measured = entries.map(([key, entryValue]) => ({
    key,
    value: entryValue,
    bytes:
      Buffer.byteLength(stringifyToolInput(entryValue), "utf8") +
      Buffer.byteLength(key, "utf8") +
      6,
  }));
  let preservedBytes = 2;
  const oversized: typeof measured = [];
  const out: Record<string, unknown> = {};
  for (const entry of measured) {
    if (
      entry.bytes <= SHORT_FIELD_PRESERVE_BYTES &&
      preservedBytes + entry.bytes <= budgetBytes * 0.5
    ) {
      out[entry.key] = entry.value;
      preservedBytes += entry.bytes;
    } else {
      oversized.push(entry);
    }
  }
  if (oversized.length === 0) return out;

  const remainingForOversized = Math.max(MIN_STRING_TRUNCATE_BYTES, budgetBytes - preservedBytes);
  const perOversizedBudget = Math.max(
    MIN_STRING_TRUNCATE_BYTES,
    Math.floor(remainingForOversized / oversized.length),
  );
  for (const entry of oversized) {
    out[entry.key] = boundValueForProjection(entry.value, perOversizedBudget, depth + 1);
  }
  return out;
}

function buildCompactFallbackInput(
  input: unknown,
  originalBytes: number,
  maxBytes: number,
): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    _projectionTruncated: true,
    _originalBytes: originalBytes,
  };
  if (isPlainRecord(input)) {
    for (const key of SUMMARY_METADATA_KEYS) {
      const value = input[key];
      if (typeof value === "string" && value.length > 0) {
        summary[key] = truncateStringHeadTailUtf8(value, SUMMARY_FIELD_MAX_BYTES);
      }
    }
  }
  if (Buffer.byteLength(stringifyToolInput(summary), "utf8") <= maxBytes) {
    return summary;
  }
  return { _projectionTruncated: true, _originalBytes: originalBytes };
}

/**
 * 将工具输入有界化为受控的 `input` 与合法 JSON `inputText`。
 * 小于限额的常规输入原样返回同一对象引用，避免无谓分配和渲染抖动。
 */
export function projectBoundedToolInput(
  input: unknown,
  maxBytes = PROTOCOL_V4_LIMITS.toolInputFinalMaxBytes,
): BoundedProjectedToolInput {
  const rawText = stringifyToolInput(input);
  const rawBytes = Buffer.byteLength(rawText, "utf8");
  if (rawBytes <= maxBytes) {
    return { input, inputText: rawText };
  }
  // 留出 JSON 转义与结构开销系数，必要时按倍缩重试直到严格落入 maxBytes。
  for (const ratio of [0.75, 0.45, 0.25]) {
    const candidate = boundValueForProjection(input, Math.floor(maxBytes * ratio), 0);
    const candidateText = stringifyToolInput(candidate);
    if (Buffer.byteLength(candidateText, "utf8") <= maxBytes) {
      return { input: candidate, inputText: candidateText };
    }
  }
  const fallback = buildCompactFallbackInput(input, rawBytes, maxBytes);
  return { input: fallback, inputText: stringifyToolInput(fallback) };
}

/** 限制流式 `inputText` 的追加字节数；超限后丢弃后续预览，等待定稿 upsert 统一收口。 */
export function sliceStreamingToolInputAppend(
  currentText: string,
  append: string,
  maxBytes = PROTOCOL_V4_LIMITS.toolInputStreamingMaxBytes,
): string {
  if (append.length === 0) return "";
  const currentBytes = Buffer.byteLength(currentText, "utf8");
  if (currentBytes >= maxBytes) return "";
  const remaining = maxBytes - currentBytes;
  if (Buffer.byteLength(append, "utf8") <= remaining) return append;
  return slicePrefixUtf8(append, remaining);
}
