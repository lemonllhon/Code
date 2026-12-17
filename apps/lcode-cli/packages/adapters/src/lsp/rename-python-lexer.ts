export interface PyToken {
  readonly kind: "id" | "op" | "nl" | "indent" | "dedent" | "lit";
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface PyLexResult {
  readonly tokens: readonly PyToken[];
  readonly nonCodeRanges: readonly { start: number; end: number }[];
  readonly hasSyntaxAnomaly: boolean;
}

const MULTI_OPS = [
  "...",
  "//=",
  "**=",
  "<<=",
  ">>=",
  ":=",
  "->",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "@=",
  "==",
  "!=",
  "<=",
  ">=",
  "//",
  "**",
  "<<",
  ">>",
];

const ID_RE = /^[\p{ID_Start}_][\p{ID_Continue}]*/u;
const STR_PREFIX_RE = /^(?:[rRuUbBfFtT]{1,2})(?=['"])/u;
const NUM_RE =
  /^(?:0[xXoObB][_0-9a-fA-F]+|\d[_0-9]*(?:\.[_0-9]*)?(?:[eE][+-]?[_0-9]+)?[jJ]?|\.\d[_0-9]*(?:[eE][+-]?[_0-9]+)?[jJ]?)/u;

export function tokenizePython(source: string): PyLexResult {
  const tokens: PyToken[] = [];
  const nonCodeRanges: Array<{ start: number; end: number }> = [];
  const len = source.length;
  const indents = [0];
  let bracketDepth = 0;
  let atLineStart = true;
  let hasSyntaxAnomaly = false;

  const scanPlainString = (pos: number, quote: string, isRaw: boolean): number => {
    const start = pos;
    let cur = pos + quote.length;
    let closed = false;
    while (cur < len) {
      if (source.startsWith(quote, cur)) {
        cur += quote.length;
        closed = true;
        break;
      }
      if (source[cur] === "\\") {
        if (!isRaw || source[cur + 1] === "\\" || source[cur + 1] === quote[0]) {
          cur = Math.min(len, cur + 2);
          continue;
        }
        cur++;
        continue;
      }
      cur++;
    }
    if (!closed) hasSyntaxAnomaly = true;
    nonCodeRanges.push({ start, end: cur });
    tokens.push({ kind: "lit", text: source.slice(start, cur), start, end: cur });
    return cur;
  };

  /**
   * 根因：此前 `scanFString` 对反斜杠一律跳过 2 个字符，会将原始 f-string（如 `rf"\{user}"`）中的 `\{` 吞掉并漏掉 `{user}` 插值。
   * 修复依据：区分 `r`/`R` 原始前缀，在原始 f-string 中反斜杠仅转义紧邻的 `\\` 或同型引号，其余情况只前进 1 位以保留后续 `{` 插值解析。
   */
  const scanFString = (pos: number, prefixLen: number, quote: string, isRaw: boolean): number => {
    let cur = pos + prefixLen + quote.length;
    let litSegStart = pos;
    let closed = false;
    while (cur < len) {
      if (source.startsWith(quote, cur)) {
        cur += quote.length;
        nonCodeRanges.push({ start: litSegStart, end: cur });
        closed = true;
        break;
      }
      if (source[cur] === "\\") {
        if (!isRaw || source[cur + 1] === "\\" || source[cur + 1] === quote[0]) {
          cur = Math.min(len, cur + 2);
          continue;
        }
        cur++;
        continue;
      }
      if (source[cur] === "{" && source[cur + 1] === "{") {
        cur += 2;
        continue;
      }
      if (source[cur] === "}" && source[cur + 1] === "}") {
        cur += 2;
        continue;
      }
      if (source[cur] === "{") {
        if (cur > litSegStart) nonCodeRanges.push({ start: litSegStart, end: cur });
        const openPos = cur;
        tokens.push({ kind: "op", text: "(", start: openPos, end: openPos + 1 });
        bracketDepth++;
        cur++;
        cur = scanExpressionInsideFString(cur, quote.length === 3);
        const closePos = Math.min(cur, len);
        bracketDepth = Math.max(0, bracketDepth - 1);
        tokens.push({ kind: "op", text: ")", start: closePos - 1, end: closePos });
        litSegStart = cur;
        continue;
      }
      cur++;
    }
    if (!closed) hasSyntaxAnomaly = true;
    return cur;
  };

  const scanFormatSpec = (startPos: number, allowNewlines: boolean): number => {
    let cur = startPos;
    let segStart = cur;
    while (cur < len && source[cur] !== "}") {
      if (!allowNewlines && (source[cur] === "\n" || source[cur] === "\r")) break;
      if (source[cur] === "{") {
        if (cur > segStart) nonCodeRanges.push({ start: segStart, end: cur });
        tokens.push({ kind: "op", text: "(", start: cur, end: cur + 1 });
        bracketDepth++;
        cur = scanExpressionInsideFString(cur + 1, allowNewlines);
        bracketDepth = Math.max(0, bracketDepth - 1);
        tokens.push({ kind: "op", text: ")", start: cur - 1, end: cur });
        segStart = cur;
        continue;
      }
      cur++;
    }
    if (cur > segStart) nonCodeRanges.push({ start: segStart, end: cur });
    return cur < len && source[cur] === "}" ? cur + 1 : cur;
  };

  const scanExpressionInsideFString = (startPos: number, allowNewlines: boolean): number => {
    let cur = startPos;
    let nestedDepth = 0;
    while (cur < len) {
      const ch = source[cur]!;
      if (nestedDepth === 0) {
        if (ch === "}") return cur + 1;
        if (ch === "!" && source[cur + 1] !== "=") {
          const convStart = cur;
          cur = Math.min(len, cur + 2);
          nonCodeRanges.push({ start: convStart, end: cur });
          if (source[cur] === ":") return scanFormatSpec(cur + 1, allowNewlines);
          if (source[cur] === "}") return cur + 1;
          continue;
        }
        if (ch === ":" && source[cur + 1] !== "=") {
          nonCodeRanges.push({ start: cur, end: cur + 1 });
          return scanFormatSpec(cur + 1, allowNewlines);
        }
      }
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        cur++;
        continue;
      }
      if (ch === "#") {
        const cStart = cur;
        while (cur < len && source[cur] !== "\n") cur++;
        nonCodeRanges.push({ start: cStart, end: cur });
        continue;
      }
      const next = scanSingleCodeToken(cur);
      if (next.kind === "open") nestedDepth++;
      else if (next.kind === "close" && nestedDepth > 0) nestedDepth--;
      cur = next.pos;
    }
    return cur;
  };

  const scanSingleCodeToken = (pos: number): { pos: number; kind: "open" | "close" | "other" } => {
    const rest = source.slice(pos);
    const prefixMatch = STR_PREFIX_RE.exec(rest);
    const strOffset = prefixMatch ? prefixMatch[0].length : 0;
    const qChar = source[pos + strOffset];
    if (qChar === "'" || qChar === '"') {
      const triple = source.slice(pos + strOffset, pos + strOffset + 3);
      const quote = triple === "'''" || triple === '"""' ? triple : qChar;
      const isFmt = Boolean(prefixMatch && /[fFtT]/u.test(prefixMatch[0]));
      const isRaw = Boolean(prefixMatch && /[rR]/u.test(prefixMatch[0]));
      const end = isFmt
        ? scanFString(pos, strOffset, quote, isRaw)
        : scanPlainString(pos + strOffset, quote, isRaw);
      if (!isFmt && strOffset > 0) {
        const last = tokens[tokens.length - 1]!;
        tokens[tokens.length - 1] = { ...last, start: pos, text: source.slice(pos, end) };
        nonCodeRanges[nonCodeRanges.length - 1] = { start: pos, end };
      }
      return { pos: end, kind: "other" };
    }
    const numMatch = NUM_RE.exec(rest);
    if (numMatch) {
      const end = pos + numMatch[0].length;
      tokens.push({ kind: "lit", text: numMatch[0], start: pos, end });
      return { pos: end, kind: "other" };
    }
    const idMatch = ID_RE.exec(rest);
    if (idMatch) {
      const end = pos + idMatch[0].length;
      tokens.push({ kind: "id", text: idMatch[0], start: pos, end });
      return { pos: end, kind: "other" };
    }
    for (const op of MULTI_OPS) {
      if (source.startsWith(op, pos)) {
        tokens.push({ kind: "op", text: op, start: pos, end: pos + op.length });
        return { pos: pos + op.length, kind: "other" };
      }
    }
    const ch = source[pos]!;
    tokens.push({ kind: "op", text: ch, start: pos, end: pos + 1 });
    if (ch === "(" || ch === "[" || ch === "{") {
      bracketDepth++;
      return { pos: pos + 1, kind: "open" };
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      return { pos: pos + 1, kind: "close" };
    }
    return { pos: pos + 1, kind: "other" };
  };

  let pos = 0;
  while (pos < len) {
    if (atLineStart && bracketDepth === 0) {
      let col = 0;
      let scan = pos;
      while (scan < len && (source[scan] === " " || source[scan] === "\t")) {
        col = source[scan] === "\t" ? col + 8 - (col % 8) : col + 1;
        scan++;
      }
      pos = scan;
      if (pos >= len) break;
      const head = source[pos]!;
      if (head === "\r" || head === "\n") {
        pos += head === "\r" && source[pos + 1] === "\n" ? 2 : 1;
        continue;
      }
      if (head === "#") {
        const cStart = pos;
        while (pos < len && source[pos] !== "\n") pos++;
        nonCodeRanges.push({ start: cStart, end: pos });
        continue;
      }
      const prev = indents[indents.length - 1]!;
      if (col > prev) {
        indents.push(col);
        tokens.push({ kind: "indent", text: "", start: pos, end: pos });
      } else if (col < prev) {
        while (indents.length > 1 && indents[indents.length - 1]! > col) {
          indents.pop();
          tokens.push({ kind: "dedent", text: "", start: pos, end: pos });
        }
      }
      atLineStart = false;
    }

    const ch = source[pos]!;
    if (ch === " " || ch === "\t" || ch === "\f") {
      pos++;
      continue;
    }
    if (ch === "\\" && (source[pos + 1] === "\n" || source[pos + 1] === "\r")) {
      pos += source[pos + 1] === "\r" && source[pos + 2] === "\n" ? 3 : 2;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      const nlEnd = pos + (ch === "\r" && source[pos + 1] === "\n" ? 2 : 1);
      if (bracketDepth === 0 && !atLineStart) {
        tokens.push({ kind: "nl", text: "\n", start: pos, end: nlEnd });
        atLineStart = true;
      }
      pos = nlEnd;
      continue;
    }
    if (ch === "#") {
      const cStart = pos;
      while (pos < len && source[pos] !== "\n") pos++;
      nonCodeRanges.push({ start: cStart, end: pos });
      continue;
    }
    pos = scanSingleCodeToken(pos).pos;
  }

  if (bracketDepth > 0) hasSyntaxAnomaly = true;
  if (!atLineStart) tokens.push({ kind: "nl", text: "\n", start: len, end: len });
  while (indents.length > 1) {
    indents.pop();
    tokens.push({ kind: "dedent", text: "", start: len, end: len });
  }
  return { tokens, nonCodeRanges, hasSyntaxAnomaly };
}

export const PY_KEYWORDS: ReadonlySet<string> = new Set(
  "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(
    " ",
  ),
);

export function isPyIdentName(tok: PyToken | undefined): tok is PyToken {
  return Boolean(tok && tok.kind === "id" && !PY_KEYWORDS.has(tok.text));
}

export function findPyMatchingClose(
  tokens: readonly PyToken[],
  openIdx: number,
  limit: number,
): number {
  const open = tokens[openIdx]?.text;
  const close = open === "(" ? ")" : open === "[" ? "]" : "}";
  let depth = 1;
  for (let i = openIdx + 1; i < limit; i++) {
    const t = tokens[i]!;
    if (t.kind === "op" && t.text === open) depth++;
    else if (t.kind === "op" && t.text === close && --depth === 0) return i;
  }
  return limit - 1;
}

export function splitPyTopLevel(
  tokens: readonly PyToken[],
  start: number,
  end: number,
  sep: string,
) {
  const parts: Array<{ from: number; to: number }> = [];
  let depth = 0;
  let cur = start;
  for (let i = start; i < end; i++) {
    const t = tokens[i]!;
    if (t.kind === "op" && (t.text === "(" || t.text === "[" || t.text === "{")) depth++;
    else if (t.kind === "op" && (t.text === ")" || t.text === "]" || t.text === "}"))
      depth = Math.max(0, depth - 1);
    else if (depth === 0 && t.text === sep) {
      parts.push({ from: cur, to: i });
      cur = i + 1;
    }
  }
  parts.push({ from: cur, to: end });
  return parts;
}

export function findPyTopLevel(
  tokens: readonly PyToken[],
  start: number,
  end: number,
  pred: (tok: PyToken, idx: number) => boolean,
): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const t = tokens[i]!;
    if (t.kind === "op" && (t.text === "(" || t.text === "[" || t.text === "{")) depth++;
    else if (t.kind === "op" && (t.text === ")" || t.text === "]" || t.text === "}"))
      depth = Math.max(0, depth - 1);
    else if (depth === 0 && pred(t, i)) return i;
  }
  return -1;
}
