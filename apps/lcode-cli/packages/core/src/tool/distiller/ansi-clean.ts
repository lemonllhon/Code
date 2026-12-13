// Deterministic ANSI/OSC escape & bare-CR spinner frame cleaner + safe UTF-8 fence truncation.
import { unpinV8SlicedString } from "./unpin-string.js";

// Matches CSI sequences (\x1b[...m), OSC sequences (\x1b]...\x07 or \x1b]...\x1b\\), and 2-byte ESC codes.
const ANSI_ESCAPE_RE =
  // eslint-disable-next-line no-control-regex
  /\u001B(?:\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/gu;

export function stripAnsiAndSpinnerNoise(text: string): string {
  if (!text) return text;
  const hasEsc = text.includes("\u001B");
  const hasCr = text.includes("\r");
  if (!hasEsc && !hasCr) return text;

  let cleaned = hasEsc ? text.replace(ANSI_ESCAPE_RE, "") : text;
  if (hasCr) {
    // Normalize CRLF -> LF first, then collapse bare-CR spinner/progress bar overwrites per line.
    cleaned = cleaned.replace(/\r\n/gu, "\n");
    if (cleaned.includes("\r")) {
      cleaned = cleaned
        .split("\n")
        .map((line) => {
          if (!line.includes("\r")) return line;
          const segments = line.split("\r");
          for (let i = segments.length - 1; i >= 0; i -= 1) {
            if (segments[i]!.length > 0) return segments[i]!;
          }
          return "";
        })
        .join("\n");
    }
  }
  return cleaned;
}

export interface TruncateFenceOptions {
  /** Preserve trailing failure/error output alongside the head preamble when over budget. */
  preserveTail?: boolean;
}

const HEAD_TAIL_MIN_BYTES = 160;
const FENCE_CLOSE_BYTES = 4;

function sliceUtf8Prefix(buf: Buffer, byteCap: number): string {
  if (byteCap <= 0 || buf.length === 0) return "";
  let end = Math.min(buf.length, byteCap);
  if (end < buf.length) {
    while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) {
      end -= 1;
    }
  }
  let kept = buf.subarray(0, end).toString("utf8");
  const lastNewline = kept.lastIndexOf("\n");
  if (lastNewline > Math.floor(kept.length * 0.7)) {
    kept = kept.slice(0, lastNewline);
  }
  return kept;
}

function sliceUtf8Suffix(buf: Buffer, byteCap: number): string {
  if (byteCap <= 0 || buf.length === 0) return "";
  let start = Math.max(0, buf.length - byteCap);
  while (start < buf.length && (buf[start]! & 0b1100_0000) === 0b1000_0000) {
    start += 1;
  }
  let kept = buf.subarray(start).toString("utf8");
  const firstNewline = kept.indexOf("\n");
  if (firstNewline >= 0 && firstNewline < Math.floor(kept.length * 0.25)) {
    kept = kept.slice(firstNewline + 1);
  }
  return kept;
}

function closeDanglingFence(kept: string, maxBytes: number): string {
  const fenceMatches = kept.match(/^```/gmu);
  if (
    fenceMatches &&
    fenceMatches.length % 2 === 1 &&
    Buffer.byteLength(kept, "utf8") + FENCE_CLOSE_BYTES <= maxBytes
  ) {
    return `${kept}\n\`\`\``;
  }
  return kept;
}

export function truncateUtf8AndCloseCodeFences(
  text: string,
  maxBytes: number,
  options?: TruncateFenceOptions,
): { text: string; truncated: boolean } {
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= maxBytes) {
    return { text, truncated: false };
  }
  if (maxBytes <= 0) {
    return { text: "", truncated: true };
  }

  // 原因：仅当原文含 Markdown 代码围栏且预算足够容纳闭合标记（"\n```" = 4B）时才预留 4 字节；
  // 旧逻辑无条件扣除 48B 会把 maxBytes <= 49 的小预算截断为单字节。
  const reserveBytes =
    text.includes("```") && maxBytes > FENCE_CLOSE_BYTES * 2 ? FENCE_CLOSE_BYTES : 0;
  const sliceBudget = Math.max(1, maxBytes - reserveBytes);
  const buf = Buffer.from(text, "utf8");

  if (options?.preserveTail && sliceBudget >= HEAD_TAIL_MIN_BYTES) {
    // 原因：测试/构建失败日志常把大量前置输出印在头部，而将真实 AssertionError / failing tests 摘要落在尾部；
    // 保留 ~30% 前导头部 + ~70% 失败尾部，避免只留头部吞掉唯一排障信息。
    const probeMarker = `\n... [distilled: truncated ${totalBytes} bytes; showing head + tail] ...\n`;
    const markerBudget = Buffer.byteLength(probeMarker, "utf8");
    const contentBudget = sliceBudget - markerBudget;
    if (contentBudget >= 64) {
      const headBudget = Math.max(24, Math.floor(contentBudget * 0.3));
      const tailBudget = Math.max(32, contentBudget - headBudget);
      const head = sliceUtf8Prefix(buf, headBudget);
      const tail = sliceUtf8Suffix(buf, tailBudget);
      const omitted = Math.max(
        1,
        buf.length - Buffer.byteLength(head, "utf8") - Buffer.byteLength(tail, "utf8"),
      );
      const marker = `\n... [distilled: truncated ${omitted} bytes; showing head + tail] ...\n`;
      const combined = closeDanglingFence(`${head}${marker}${tail}`, maxBytes);
      if (Buffer.byteLength(combined, "utf8") <= maxBytes) {
        return { text: unpinV8SlicedString(combined, text.length), truncated: true };
      }
    }
  }

  const kept = closeDanglingFence(sliceUtf8Prefix(buf, sliceBudget), maxBytes);
  return { text: unpinV8SlicedString(kept, text.length), truncated: true };
}
