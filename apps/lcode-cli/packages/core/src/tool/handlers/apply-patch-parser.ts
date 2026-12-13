// ============================================================
// ApplyPatch Parser & 4-Pass Sequence Matcher
// ============================================================

const PATCH_BEGIN = "*** Begin Patch";
const PATCH_END = "*** End Patch";
const PATCH_EOF = "*** End of File";
const PATCH_ADD = "*** Add File: ";
const PATCH_DELETE = "*** Delete File: ";
const PATCH_UPDATE = "*** Update File: ";
const PATCH_MOVE = "*** Move to: ";

export interface ApplyPatchHunk {
  contextHeader?: string;
  isEndOfFile: boolean;
  lineNumber: number;
  newLines: string[];
  oldLines: string[];
}

export type ApplyPatchOperation =
  | {
      content: string;
      kind: "add";
      lineNumber: number;
      path: string;
    }
  | {
      kind: "delete";
      lineNumber: number;
      path: string;
    }
  | {
      hunks: ApplyPatchHunk[];
      kind: "update";
      lineNumber: number;
      moveTo?: string;
      path: string;
    };

export class ApplyPatchParseError extends Error {
  constructor(
    readonly lineNumber: number,
    readonly reason: string,
  ) {
    super(`Invalid patch at line ${lineNumber}: ${reason}`);
    this.name = "ApplyPatchParseError";
  }
}

export type ApplyPatchHunkResult =
  | { after: string; ok: true }
  | {
      failure: {
        hunkLineNumber: number;
        preview: string;
        stage: "context" | "lines";
      };
      ok: false;
    };

interface NumberedLine {
  number: number;
  text: string;
}

function unwrapPatchLines(rawPatch: string): NumberedLine[] {
  const leadingMatch = /^\s+/u.exec(rawPatch);
  const lineOffset = leadingMatch ? leadingMatch[0].split("\n").length - 1 : 0;
  let lines = rawPatch
    .trim()
    .split(/\r?\n/u)
    .map((text, index) => ({ number: lineOffset + index + 1, text }));

  const first = lines[0];
  const last = lines.at(-1);
  if (
    first &&
    last &&
    (first.text === "<<EOF" || first.text === "<<'EOF'" || first.text === '<<"EOF"') &&
    last.text.endsWith("EOF") &&
    lines.length >= 4
  ) {
    lines = lines.slice(1, -1);
  }

  const beginLine = lines[0];
  const endLine = lines.at(-1);
  if (!beginLine || beginLine.text.trim() !== PATCH_BEGIN) {
    throw new ApplyPatchParseError(beginLine?.number ?? 1, `Expected '${PATCH_BEGIN}'`);
  }
  if (!endLine || endLine.text.trim() !== PATCH_END) {
    throw new ApplyPatchParseError(endLine?.number ?? lines.length, `Expected '${PATCH_END}'`);
  }
  return lines;
}

function assertValidUpdateHunks(
  op: ApplyPatchOperation | undefined,
  lineNumber: number,
): void {
  if (op?.kind !== "update") return;
  const last = op.hunks.at(-1);
  if (!last) {
    throw new ApplyPatchParseError(
      op.lineNumber,
      `Update section for '${op.path}' must contain at least one hunk`,
    );
  }
  if (last.oldLines.length === 0 && last.newLines.length === 0) {
    throw new ApplyPatchParseError(
      lineNumber,
      "Update hunk must contain context, added (+), or removed (-) lines",
    );
  }
}

function consumeUpdateLine(
  op: Extract<ApplyPatchOperation, { kind: "update" }>,
  line: NumberedLine,
): void {
  const trimmedEnd = line.text.trimEnd();
  const prev = op.hunks.at(-1);
  const isHunkHeader = trimmedEnd === "@@" || trimmedEnd.startsWith("@@ ");

  if (prev?.isEndOfFile) {
    if (trimmedEnd === "") return;
    if (!isHunkHeader) {
      throw new ApplyPatchParseError(line.number, `Expected '@@' after '${PATCH_EOF}'`);
    }
  }

  if (!prev && op.moveTo === undefined && trimmedEnd.startsWith(PATCH_MOVE)) {
    const dest = trimmedEnd.slice(PATCH_MOVE.length).trim();
    if (!dest) {
      throw new ApplyPatchParseError(line.number, "Move target path must not be empty");
    }
    op.moveTo = dest;
    return;
  }

  if (isHunkHeader) {
    if (prev && prev.oldLines.length === 0 && prev.newLines.length === 0) {
      throw new ApplyPatchParseError(
        line.number,
        "Update hunk must contain context, added (+), or removed (-) lines",
      );
    }
    const next: ApplyPatchHunk = {
      ...(trimmedEnd.startsWith("@@ ") ? { contextHeader: trimmedEnd.slice(3) } : {}),
      isEndOfFile: false,
      lineNumber: line.number,
      newLines: [],
      oldLines: [],
    };
    op.hunks.push(next);
    return;
  }

  if (trimmedEnd === PATCH_EOF) {
    if (prev) {
      if (prev.oldLines.length === 0 && prev.newLines.length === 0) {
        throw new ApplyPatchParseError(
          line.number,
          "Update hunk must contain context, added (+), or removed (-) lines",
        );
      }
      prev.isEndOfFile = true;
    }
    return;
  }

  const prefix = line.text[0];
  if (line.text !== "" && prefix !== " " && prefix !== "+" && prefix !== "-") {
    throw new ApplyPatchParseError(
      line.number,
      "Expected context (' '), added ('+'), removed ('-') line, or '@@'",
    );
  }

  let target = prev;
  if (!target) {
    target = { isEndOfFile: false, lineNumber: line.number, newLines: [], oldLines: [] };
    op.hunks.push(target);
  }

  const body = line.text === "" ? "" : line.text.slice(1);
  if (prefix === "+") {
    target.newLines.push(body);
  } else if (prefix === "-") {
    target.oldLines.push(body);
  } else {
    target.oldLines.push(body);
    target.newLines.push(body);
  }
}

export function parseApplyPatch(rawPatch: string): ApplyPatchOperation[] {
  const lines = unwrapPatchLines(rawPatch);
  const operations: ApplyPatchOperation[] = [];
  let finished = false;

  for (let idx = 1; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    const current = operations.at(-1);
    const isLast = idx === lines.length - 1;
    const header =
      current?.kind === "update" && !isLast ? line.text.trimEnd() : line.text.trim();

    if (finished && !isLast) {
      if (line.text.trim() !== "") {
        throw new ApplyPatchParseError(line.number, `Unexpected content after '${PATCH_END}'`);
      }
      continue;
    }

    if (header === PATCH_END) {
      assertValidUpdateHunks(current, line.number);
      finished = true;
      continue;
    }

    if (header.startsWith(PATCH_ADD)) {
      assertValidUpdateHunks(current, line.number);
      const path = header.slice(PATCH_ADD.length).trim();
      if (!path) throw new ApplyPatchParseError(line.number, "Add File path must not be empty");
      operations.push({ content: "", kind: "add", lineNumber: line.number, path });
      continue;
    }

    if (header.startsWith(PATCH_DELETE)) {
      assertValidUpdateHunks(current, line.number);
      const path = header.slice(PATCH_DELETE.length).trim();
      if (!path) throw new ApplyPatchParseError(line.number, "Delete File path must not be empty");
      operations.push({ kind: "delete", lineNumber: line.number, path });
      continue;
    }

    if (header.startsWith(PATCH_UPDATE)) {
      assertValidUpdateHunks(current, line.number);
      const path = header.slice(PATCH_UPDATE.length).trim();
      if (!path) throw new ApplyPatchParseError(line.number, "Update File path must not be empty");
      operations.push({ hunks: [], kind: "update", lineNumber: line.number, path });
      continue;
    }

    if (current?.kind === "add" && line.text.startsWith("+")) {
      current.content += `${line.text.slice(1)}\n`;
      continue;
    }

    if (current?.kind === "update") {
      consumeUpdateLine(current, line);
      continue;
    }

    throw new ApplyPatchParseError(
      line.number,
      "Expected '*** Add File:', '*** Delete File:', '*** Update File:', or '+' content line",
    );
  }

  return operations;
}

export function extractApplyPatchPaths(rawPatch: string): string[] {
  const paths: string[] = [];
  for (const rawLine of rawPatch.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    for (const prefix of [PATCH_ADD, PATCH_DELETE, PATCH_UPDATE, PATCH_MOVE]) {
      if (trimmed.startsWith(prefix)) {
        const candidate = trimmed.slice(prefix.length).trim();
        if (candidate) paths.push(candidate);
      }
    }
  }
  return paths;
}

function normalizeUnicodePunctuation(line: string): string {
  return line
    .trim()
    .replace(/[\u2010-\u2015\u2212]/gu, "-")
    .replace(/[\u2018-\u201B]/gu, "'")
    .replace(/[\u201C-\u201F]/gu, '"')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/gu, " ");
}

const SEQUENCE_MATCH_PASSES: ReadonlyArray<(line: string) => string> = [
  (line) => line,
  (line) => line.trimEnd(),
  (line) => line.trim(),
  normalizeUnicodePunctuation,
];

function findLineSequence(
  sourceLines: readonly string[],
  pattern: readonly string[],
  startIndex: number,
  anchorEndOfFile: boolean,
): number | undefined {
  if (pattern.length === 0) return startIndex;
  if (pattern.length > sourceLines.length) return undefined;
  const maxStart = sourceLines.length - pattern.length;
  const minStart = anchorEndOfFile ? maxStart : startIndex;
  if (minStart > maxStart) return undefined;

  for (const normalize of SEQUENCE_MATCH_PASSES) {
    const normalizedPattern = pattern.map(normalize);
    for (let idx = minStart; idx <= maxStart; idx += 1) {
      let matched = true;
      for (let offset = 0; offset < normalizedPattern.length; offset += 1) {
        if (normalize(sourceLines[idx + offset]!) !== normalizedPattern[offset]) {
          matched = false;
          break;
        }
      }
      if (matched) return idx;
    }
  }
  return undefined;
}

export function applyPatchHunks(
  beforeLf: string,
  hunks: readonly ApplyPatchHunk[],
): ApplyPatchHunkResult {
  const sourceLines = beforeLf.split("\n");
  const hadTrailingNewline = beforeLf.endsWith("\n");
  if (hadTrailingNewline && sourceLines.at(-1) === "") {
    sourceLines.pop();
  }

  const edits: Array<{ newLines: readonly string[]; oldLength: number; start: number }> = [];
  let cursor = 0;

  for (const hunk of hunks) {
    if (hunk.contextHeader !== undefined && hunk.contextHeader.trim().length > 0) {
      const ctxHit = findLineSequence(sourceLines, [hunk.contextHeader], cursor, false);
      if (ctxHit === undefined) {
        return {
          failure: {
            hunkLineNumber: hunk.lineNumber,
            preview: hunk.contextHeader.slice(0, 80),
            stage: "context",
          },
          ok: false,
        };
      }
      cursor = ctxHit + 1;
    }

    if (hunk.oldLines.length === 0) {
      edits.push({ newLines: hunk.newLines, oldLength: 0, start: sourceLines.length });
      continue;
    }

    let pattern: readonly string[] = hunk.oldLines;
    let replacement: readonly string[] = hunk.newLines;
    let found = findLineSequence(sourceLines, pattern, cursor, hunk.isEndOfFile);
    if (found === undefined && pattern.at(-1) === "") {
      pattern = pattern.slice(0, -1);
      if (replacement.at(-1) === "") replacement = replacement.slice(0, -1);
      found = findLineSequence(sourceLines, pattern, cursor, hunk.isEndOfFile);
    }
    if (found === undefined) {
      return {
        failure: {
          hunkLineNumber: hunk.lineNumber,
          preview: (hunk.oldLines[0] ?? "").slice(0, 80),
          stage: "lines",
        },
        ok: false,
      };
    }

    edits.push({ newLines: replacement, oldLength: pattern.length, start: found });
    cursor = found + pattern.length;
  }

  edits.sort((left, right) => left.start - right.start);
  const resultLines = [...sourceLines];
  for (let idx = edits.length - 1; idx >= 0; idx -= 1) {
    const edit = edits[idx]!;
    resultLines.splice(edit.start, edit.oldLength, ...edit.newLines);
  }

  if (resultLines.length === 0) {
    return { after: "", ok: true };
  }
  return {
    after: `${resultLines.join("\n")}\n`,
    ok: true,
  };
}
