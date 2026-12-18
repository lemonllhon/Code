export interface BlockSqueezeOptions {
  minTableLines?: number;
  keepHeadTableRows?: number;
  keepTailTableRows?: number;
  minRepeatLines?: number;
  maxSingleLineChars?: number;
}

const DEFAULT_MIN_TABLE_LINES = 12;
const DEFAULT_KEEP_HEAD_TABLE_ROWS = 5;
const DEFAULT_KEEP_TAIL_TABLE_ROWS = 2;
const DEFAULT_MIN_REPEAT_LINES = 4;
const DEFAULT_MAX_SINGLE_LINE_CHARS = 800;

function isPipeTableLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 3 || !trimmed.startsWith("|") || !trimmed.endsWith("|")) {
    return false;
  }
  let pipes = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed.charCodeAt(i) === 124) pipes += 1;
  }
  return pipes >= 3;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!isPipeTableLine(trimmed)) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch !== "|" && ch !== "-" && ch !== ":" && ch !== " " && ch !== "\t") {
      return false;
    }
  }
  return trimmed.includes("-");
}

/**
 * 轻度规范化日志/输出行模板，用于检测连续重复行块（O(L) 线性复杂度，零回溯正则）：
 * 屏蔽 ISO 时间戳、时钟、毫秒耗数值与纯数字计数。
 */
function normalizeRepeatKey(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/gu, "<TS>")
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/gu, "<TIME>")
    .replace(/\b0x[0-9a-fA-F]{6,}\b/gu, "<HEX>")
    .replace(/\b\d+(?:\.\d+)?(?:ms|s|kb|mb|gb|%)\b/giu, "<METRIC>")
    .replace(/\b\d{2,}\b/gu, "<N>");
}

function clipLongLine(line: string, maxChars: number): string {
  if (line.length <= maxChars) return line;
  const headLen = Math.floor(maxChars * 0.65);
  const tailLen = Math.max(40, maxChars - headLen - 28);
  const omitted = line.length - headLen - tailLen;
  if (omitted <= 16) return line;
  return `${line.slice(0, headLen)} [… ${omitted} chars omitted …] ${line.slice(-tailLen)}`;
}

function foldLargeTables(
  lines: readonly string[],
  minTableLines: number,
  keepHead: number,
  keepTail: number,
): string[] {
  const output: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!isPipeTableLine(lines[i]!)) {
      output.push(lines[i]!);
      i += 1;
      continue;
    }
    let j = i;
    while (j < lines.length && isPipeTableLine(lines[j]!)) {
      j += 1;
    }
    const blockLen = j - i;
    const hasHeaderSep = blockLen >= 2 && isTableSeparatorLine(lines[i + 1]!);
    const headerLines = hasHeaderSep ? 2 : 1;
    const dataRows = blockLen - headerLines;
    if (blockLen >= minTableLines && dataRows > keepHead + keepTail + 1) {
      for (let k = i; k < i + headerLines + keepHead; k += 1) {
        output.push(lines[k]!);
      }
      const omittedRows = dataRows - keepHead - keepTail;
      output.push(`[… ${omittedRows} table rows omitted …]`);
      for (let k = j - keepTail; k < j; k += 1) {
        output.push(lines[k]!);
      }
    } else {
      for (let k = i; k < j; k += 1) {
        output.push(lines[k]!);
      }
    }
    i = j;
  }
  return output;
}

function foldRepetitiveRuns(lines: readonly string[], minRepeat: number): string[] {
  const output: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const key = normalizeRepeatKey(lines[i]!);
    if (!key) {
      output.push(lines[i]!);
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < lines.length && normalizeRepeatKey(lines[j]!) === key) {
      j += 1;
    }
    const runLen = j - i;
    if (runLen >= minRepeat) {
      output.push(lines[i]!);
      output.push(`[… repeated ${runLen - 1} more times …]`);
    } else {
      for (let k = i; k < j; k += 1) {
        output.push(lines[k]!);
      }
    }
    i = j;
  }
  return output;
}

/**
 * Microcompact 边界专用结构化文本压缩：
 * 1. 折叠超长 Markdown/管道表格（保留表头、分隔线、前 5 行与末 2 行）；
 * 2. 折叠连续重复或仅时间戳/数值不同的日志行块；
 * 3. 裁剪单行超长噪音。
 * 仅在确实缩短原文时返回压缩结果，绝不产生负优化，且不影响活跃前缀 KV-Cache。
 */
export function squeezeLargeTablesAndRepetitiveBlocks(
  text: string,
  options: BlockSqueezeOptions = {},
): string {
  if (text.length < 256) return text;
  const minTableLines = options.minTableLines ?? DEFAULT_MIN_TABLE_LINES;
  const keepHead = options.keepHeadTableRows ?? DEFAULT_KEEP_HEAD_TABLE_ROWS;
  const keepTail = options.keepTailTableRows ?? DEFAULT_KEEP_TAIL_TABLE_ROWS;
  const minRepeat = options.minRepeatLines ?? DEFAULT_MIN_REPEAT_LINES;
  const maxSingleLineChars = options.maxSingleLineChars ?? DEFAULT_MAX_SINGLE_LINE_CHARS;

  const rawLines = text.split("\n");
  const tableFolded = foldLargeTables(rawLines, minTableLines, keepHead, keepTail);
  const repeatFolded = foldRepetitiveRuns(tableFolded, minRepeat);
  const clipped = repeatFolded.map((line) => clipLongLine(line, maxSingleLineChars));
  const candidate = clipped.join("\n");
  return candidate.length < text.length ? candidate : text;
}
