import { addReadLineNumbers } from "../read-file-state.js";

const RECOVERY_CONTEXT_LINES = 20;
const MAX_ANCHOR_CHECKS = 4;
const MIN_ANCHOR_LENGTH = 12;
const SNIPPET_RADIUS_LINES = 8;
const SNIPPET_MAX_BYTES = 2048;
const MIN_SINGLE_LINE_SIMILARITY = 0.65;
const MIN_SINGLE_LINE_MARGIN = 0.12;
const TRAILING_PUNCTUATION_RE = /[\s;；。，,:.：]+$/u;
const BACKTICK_SPAN_RE = /`([^`\n]{3,80})`/gu;

export type RecoveryLocation =
  | { kind: "staged_conflict"; line: number; snippet?: string }
  | { kind: "multiline_anchor"; line: number; snippet?: string }
  | { kind: "singleline_close"; line: number; snippet?: string }
  | { kind: "none" };

export function locateMismatchInContent(params: {
  originalContent: string;
  stagedContent?: string;
  oldString: string;
  failedIndex: number;
  includeSnippet: boolean;
}): RecoveryLocation {
  const { originalContent, stagedContent, oldString, failedIndex, includeSnippet } = params;
  const activeContent = stagedContent ?? originalContent;
  const originalIndex = failedIndex > 0 ? uniqueIndexOf(originalContent, oldString) : undefined;
  if (originalIndex !== undefined) {
    const line = lineAt(originalContent, originalIndex);
    return {
      kind: "staged_conflict",
      line,
      ...(includeSnippet ? { snippet: formatRecoverySnippet(activeContent, line) } : {}),
    };
  }
  const multiAnchor = findExactAnchorLine(activeContent, oldString);
  if (multiAnchor !== undefined) {
    return {
      kind: "multiline_anchor",
      line: multiAnchor,
      ...(includeSnippet ? { snippet: formatRecoverySnippet(activeContent, multiAnchor) } : {}),
    };
  }
  const singleLine = findSingleLineCloseMatch(activeContent, oldString);
  if (singleLine !== undefined) {
    return {
      kind: "singleline_close",
      line: singleLine,
      ...(includeSnippet ? { snippet: formatRecoverySnippet(activeContent, singleLine) } : {}),
    };
  }
  return { kind: "none" };
}

export function findMatchLines(content: string, needle: string, maxLines = 6): number[] {
  if (!needle) return [];
  const lines: number[] = [];
  let pos = 0;
  while (pos < content.length && lines.length < maxLines) {
    const idx = content.indexOf(needle, pos);
    if (idx === -1) break;
    lines.push(lineAt(content, idx));
    pos = idx + Math.max(needle.length, 1);
  }
  return lines;
}

/** 生成受字节上限约束的 L±8 行带行号窗口，仅用于已获 Read 授权文件的模型恢复反馈。 */
export function formatRecoverySnippet(content: string, centerLine: number): string | undefined {
  const lines = content.split("\n");
  if (lines.length === 0) return undefined;
  const start = Math.max(1, centerLine - SNIPPET_RADIUS_LINES);
  const end = Math.min(lines.length, centerLine + SNIPPET_RADIUS_LINES);
  const numbered = addReadLineNumbers({
    content: lines.slice(start - 1, end).join("\n"),
    startLine: start,
  });
  if (Buffer.byteLength(numbered, "utf8") <= SNIPPET_MAX_BYTES) return numbered;
  const out: string[] = [];
  let bytes = 0;
  for (const row of numbered.split("\n")) {
    const rowBytes = Buffer.byteLength(row, "utf8") + (out.length > 0 ? 1 : 0);
    if (bytes + rowBytes > SNIPPET_MAX_BYTES) break;
    out.push(row);
    bytes += rowBytes;
  }
  return out.length > 0 ? out.join("\n") : undefined;
}

function findExactAnchorLine(content: string, oldString: string): number | undefined {
  if (!oldString.includes("\n")) return undefined;
  const checked = new Set<string>();
  let anchor: number | undefined;
  for (const text of oldString.split("\n")) {
    if (text.trim().length < MIN_ANCHOR_LENGTH || checked.has(text)) continue;
    checked.add(text);
    const index = uniqueIndexOf(content, text, true);
    if (index !== undefined) {
      const line = lineAt(content, index);
      if (anchor !== undefined && Math.abs(line - anchor) > RECOVERY_CONTEXT_LINES)
        return undefined;
      anchor ??= line;
    }
    if (checked.size === MAX_ANCHOR_CHECKS) break;
  }
  return anchor;
}

/** 单行 old_string 只读定位：依次尝试去末尾标点精确行、反引号标识符唯一行、高置信归一化相似度唯一行。 */
function findSingleLineCloseMatch(content: string, oldString: string): number | undefined {
  if (oldString.includes("\n")) return undefined;
  const trimmed = oldString.trim();
  if (trimmed.length < 6) return undefined;
  const lines = content.split("\n");

  // 1. 去除末尾标点后唯一精确命中（例如中文分号 `；` vs 句号 `。`）。
  const normSearch = normalizeSingleLine(trimmed);
  if (normSearch.length >= 6) {
    let punctMatch: number | undefined;
    let multiple = false;
    for (let i = 0; i < lines.length; i++) {
      if (normalizeSingleLine(lines[i]!) !== normSearch) continue;
      if (punctMatch !== undefined) {
        multiple = true;
        break;
      }
      punctMatch = i + 1;
    }
    if (!multiple && punctMatch !== undefined) return punctMatch;
  }

  // 2. 提取反引号内标识符（如 `--resume`），若仅唯一一行包含且 bigram 相似度 >= 0.45 则定位。
  for (const match of trimmed.matchAll(BACKTICK_SPAN_RE)) {
    const token = match[1]!;
    let hitLine: number | undefined;
    let multiple = false;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]!.includes(token)) continue;
      if (hitLine !== undefined) {
        multiple = true;
        break;
      }
      hitLine = i + 1;
    }
    if (!multiple && hitLine !== undefined) {
      if (diceSimilarity(normSearch, normalizeSingleLine(lines[hitLine - 1]!)) >= 0.45) {
        return hitLine;
      }
    }
  }

  // 3. 归一化 bigram 相似度唯一高置信匹配（例如版本号 `v5.3.2` vs `v5.1.6`）。
  if (normSearch.length < 10) return undefined;
  let bestScore = 0;
  let secondScore = 0;
  let bestLine: number | undefined;
  for (let i = 0; i < lines.length; i++) {
    const candidate = normalizeSingleLine(lines[i]!);
    if (candidate.length < 6) continue;
    const score = diceSimilarity(normSearch, candidate);
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestLine = i + 1;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }
  if (
    bestLine !== undefined &&
    bestScore >= MIN_SINGLE_LINE_SIMILARITY &&
    bestScore - secondScore >= MIN_SINGLE_LINE_MARGIN
  ) {
    return bestLine;
  }
  return undefined;
}

function normalizeSingleLine(line: string): string {
  return line.trim().replace(TRAILING_PUNCTUATION_RE, "").replace(/\s+/gu, " ");
}

function diceSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < left.length - 1; i++) {
    const pair = left.slice(i, i + 2);
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < right.length - 1; i++) {
    const pair = right.slice(i, i + 2);
    const n = counts.get(pair);
    if (n && n > 0) {
      overlap++;
      counts.set(pair, n - 1);
    }
  }
  return (2 * overlap) / (left.length - 1 + (right.length - 1));
}

function uniqueIndexOf(content: string, search: string, wholeLine = false): number | undefined {
  if (!search) return undefined;
  let found: number | undefined;
  for (
    let index = content.indexOf(search);
    index !== -1;
    index = content.indexOf(search, index + 1)
  ) {
    const end = index + search.length;
    if (
      wholeLine &&
      ((index > 0 && content[index - 1] !== "\n") ||
        (end < content.length && content[end] !== "\n"))
    )
      continue;
    if (found !== undefined) return undefined;
    found = index;
  }
  return found;
}

function lineAt(content: string, index: number): number {
  let line = 1;
  for (
    let next = content.indexOf("\n");
    next !== -1 && next < index;
    next = content.indexOf("\n", next + 1)
  ) {
    line++;
  }
  return line;
}
