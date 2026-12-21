import { isSameDocumentUri } from "./connection-status.js";
import { isRecord, LspError, malformed } from "./documents.js";
import type { RenamedSpan } from "./rename-safety.js";

export function unsupportedEditPreview(message = "A complete text-only edit is required."): never {
  throw new LspError("unsupported_operation", message);
}

// 根因：此前仅在 win32 归一盘符并按原始字符串比对 `uri === anchor`，导致 vscode-uri 对 `(`, `)`, `@`, `+`, `:` 等字符
// 百分号编码后（如 Next.js `(group)`、SvelteKit `+page.ts`）或 macOS `/var`↔`/private/var`/APFS 大小写变体直接报 unsupported_operation。
// 修复依据：统一走 `isSameDocumentUri` 按解码后的规范路径与卷大小写语义匹配锚点。
function anchorUri(uri: string, anchor?: string): string {
  if (!anchor) return uri;
  return uri === anchor || isSameDocumentUri(uri, anchor) ? anchor : uri;
}

export function normalizeWorkspaceEditChanges(
  edit: unknown,
  anchor?: string,
  version?: number,
): Map<string, unknown[]> {
  if (!isRecord(edit) || edit.changeAnnotations) return unsupportedEditPreview();
  const changes = new Map<string, unknown[]>();
  if (Array.isArray(edit.documentChanges) && edit.changes === undefined) {
    for (const item of edit.documentChanges) {
      if (
        !isRecord(item) ||
        item.kind ||
        !isRecord(item.textDocument) ||
        typeof item.textDocument.uri !== "string" ||
        !Array.isArray(item.edits)
      ) {
        return unsupportedEditPreview();
      }
      const uri = anchorUri(item.textDocument.uri, anchor);
      if (
        changes.has(uri) ||
        (item.textDocument.version != null &&
          (uri !== anchor || item.textDocument.version !== version))
      ) {
        return unsupportedEditPreview();
      }
      changes.set(uri, item.edits);
    }
  } else if (isRecord(edit.changes) && edit.documentChanges === undefined) {
    for (const [uri, list] of Object.entries(edit.changes)) {
      if (!Array.isArray(list)) return malformed();
      const target = anchorUri(uri, anchor);
      if (changes.has(target)) return unsupportedEditPreview();
      changes.set(target, list);
    }
  } else {
    return unsupportedEditPreview();
  }
  if (changes.size > 20) {
    return unsupportedEditPreview(
      `Edit preview exceeds the 20-file limit (${changes.size} files).`,
    );
  }
  return changes;
}

export function applyTextEdits(
  text: string,
  edits: unknown[],
  skipBeforeStarts?: ReadonlySet<number>,
): { before: string; after: string; spans: RenamedSpan[] } {
  // 行索引必须与查询/编辑共用一套换行识别：CRLF、LF 以及少见的 CR-only 都是行分隔符。
  const breaks = /\r\n|\n|\r/gu;
  const lines = text.split(breaks);
  const rawStarts = [0];
  for (const match of text.matchAll(breaks)) rawStarts.push(match.index + match[0].length);
  const before = lines.join("\n");
  const lfStarts = [0];
  for (let i = 0; i < lines.length - 1; i++) lfStarts.push(lfStarts[i]! + lines[i]!.length + 1);

  function offset(pos: unknown): number {
    if (!isRecord(pos)) return malformed();
    const { line, character } = pos;
    if (
      typeof line !== "number" ||
      typeof character !== "number" ||
      !Number.isSafeInteger(line) ||
      !Number.isSafeInteger(character) ||
      line < 0 ||
      character < 0 ||
      character > (lines[line]?.length ?? -1)
    ) {
      return malformed();
    }
    const rawIndex = rawStarts[line]! + character;
    if (/[\uDC00-\uDFFF]/u.test(text.charAt(rawIndex))) return malformed();
    return lfStarts[line]! + character;
  }

  const ranges = edits
    .map((edit) => {
      if (
        !isRecord(edit) ||
        edit.annotationId !== undefined ||
        typeof edit.newText !== "string" ||
        edit.newText.includes("\0") ||
        !isRecord(edit.range)
      ) {
        return unsupportedEditPreview();
      }
      return {
        beforeStart: offset(edit.range.start),
        beforeEnd: offset(edit.range.end),
        replacement: edit.newText.replace(/\r\n?/gu, "\n"),
      };
    })
    .sort((a, b) => a.beforeStart - b.beforeStart || a.beforeEnd - b.beforeEnd);

  let cursor = 0;
  let afterLen = 0;
  let prevBeforeStart = -1;
  const parts: string[] = [];
  const spans: RenamedSpan[] = [];
  for (const { beforeStart, beforeEnd, replacement } of ranges) {
    if (
      beforeStart > beforeEnd ||
      beforeEnd > before.length ||
      beforeStart < cursor ||
      beforeStart === prevBeforeStart
    ) {
      return unsupportedEditPreview();
    }
    prevBeforeStart = beforeStart;
    if (skipBeforeStarts?.has(beforeStart)) continue;
    const unchanged = before.slice(cursor, beforeStart);
    parts.push(unchanged, replacement);
    afterLen += unchanged.length;
    const afterStart = afterLen;
    afterLen += replacement.length;
    spans.push({ beforeStart, beforeEnd, afterStart, afterEnd: afterLen });
    cursor = beforeEnd;
  }
  parts.push(before.slice(cursor));
  return { before, after: parts.join(""), spans };
}

function findFirstSequence(
  lines: readonly string[],
  pattern: readonly string[],
  startIndex: number,
): number {
  const maxStart = lines.length - pattern.length;
  for (let idx = startIndex; idx <= maxStart; idx++) {
    let matched = true;
    for (let offset = 0; offset < pattern.length; offset++) {
      if (lines[idx + offset] !== pattern[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return idx;
  }
  return -1;
}

export function buildUniquePatchHunk(before: string, after: string): string[] {
  const from = before.split("\n");
  const to = after.split("\n");
  if (before.endsWith("\n")) from.pop();
  if (after.endsWith("\n")) to.pop();
  let diffStart = 0;
  while (diffStart < Math.min(from.length, to.length) && from[diffStart] === to[diffStart]) {
    diffStart++;
  }
  const baseStart = Math.max(0, diffStart - 1);
  let end = 0;
  while (
    Math.min(from.length, to.length) - baseStart > end &&
    from.at(-1 - end) === to.at(-1 - end)
  ) {
    end++;
  }
  end = Math.max(0, end - 1);

  // 根因：仅保留 1 行前置上下文时，若同文件前部存在相同局部代码块，ApplyPatch 解析器会优先命中前一个重复块并触发摘要不匹配。
  // 修复依据：当前置切片并非全文件首处匹配时，优先向上选取唯一非空锚点行作为 `@@ <header>`，无唯一锚点时向前扩展只读上下文行直至唯一定位。
  const oldCore = from.slice(baseStart, from.length - end);
  let header = "@@";
  let contextStart = baseStart;
  if (oldCore.length > 0 && findFirstSequence(from, oldCore, 0) !== baseStart) {
    let anchored = false;
    for (let h = baseStart - 1; h >= 0; h--) {
      const candidate = from[h]!.trimEnd();
      if (!candidate.trim()) continue;
      const exactHit = from.indexOf(candidate);
      if (exactHit !== -1 && exactHit !== h) continue;
      if (from.findIndex((line) => line.trimEnd() === candidate) !== h) continue;
      if (findFirstSequence(from, oldCore, h + 1) === baseStart) {
        header = "@@ " + candidate;
        anchored = true;
        break;
      }
    }
    if (!anchored) {
      while (
        contextStart > 0 &&
        findFirstSequence(from, from.slice(contextStart, from.length - end), 0) !== contextStart
      ) {
        contextStart--;
      }
    }
  }
  return [
    header,
    ...from.slice(contextStart, baseStart).map((line) => " " + line),
    ...oldCore.map((line) => "-" + line),
    ...to.slice(baseStart, to.length - end).map((line) => "+" + line),
  ];
}
