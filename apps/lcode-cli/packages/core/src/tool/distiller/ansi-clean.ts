// Deterministic ANSI/OSC escape & bare-CR spinner frame cleaner + safe UTF-8 fence truncation.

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

export function truncateUtf8AndCloseCodeFences(
  text: string,
  maxBytes: number,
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
  const FENCE_CLOSE_BYTES = 4;
  const reserveBytes =
    text.includes("```") && maxBytes > FENCE_CLOSE_BYTES * 2 ? FENCE_CLOSE_BYTES : 0;
  const sliceBudget = Math.max(1, maxBytes - reserveBytes);
  const buf = Buffer.from(text, "utf8");
  let end = Math.min(buf.length, sliceBudget);

  // Back up to a valid UTF-8 codepoint start boundary so we never emit U+FFFD.
  while (end > 0 && (buf[end]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }

  let kept = buf.subarray(0, end).toString("utf8");
  const lastNewline = kept.lastIndexOf("\n");
  if (lastNewline > Math.floor(kept.length * 0.7)) {
    kept = kept.slice(0, lastNewline);
  }

  // Close an unclosed triple-backtick code fence if truncation cut inside one.
  const fenceMatches = kept.match(/^```/gmu);
  if (
    fenceMatches &&
    fenceMatches.length % 2 === 1 &&
    Buffer.byteLength(kept, "utf8") + FENCE_CLOSE_BYTES <= maxBytes
  ) {
    kept += "\n```";
  }

  return { text: kept, truncated: true };
}
