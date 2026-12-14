const PATH_PROSE_STOPWORDS = /* @__PURE__ */ new Set([
  "and",
  "or",
  "uses",
  "from",
  "in",
  "to",
  "at",
  "by",
  "for",
  "of",
  "is",
  "are",
  "was",
  "were",
  "has",
  "have",
  "not",
  "but",
  "on",
  "as",
  "imports",
  "requires",
  "exports",
  "found",
  "missing",
  "cannot",
  "see",
]);

export const CJK_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export const FULLWIDTH_PUNCT_RE = /[\u3000-\u303F\uFF00-\uFFEF]/u;
// 编译器的行列定位属于文件尾，不能因目录只有单个汉字而漏判路径。
export const FILE_EXT_RE = /\.[a-z][a-z0-9+_#-]{0,11}(?::\d+){0,2}$/iu;

const BALANCED_PAIRS: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "（": "）",
  "【": "】",
};

function isPathStopChar(ch: string): boolean {
  return (
    ch <= " " ||
    ch === '"' ||
    ch === "'" ||
    ch === "`" ||
    ch === "<" ||
    ch === ">" ||
    ch === "(" ||
    ch === ")" ||
    ch === "[" ||
    ch === "]" ||
    ch === "{" ||
    ch === "}" ||
    ch === "," ||
    ch === ";" ||
    ch === "/" ||
    ch === "\\" ||
    FULLWIDTH_PUNCT_RE.test(ch)
  );
}

function isGroupStopChar(ch: string): boolean {
  return (
    ch < " " ||
    ch === '"' ||
    ch === "`" ||
    ch === "<" ||
    ch === ">" ||
    ch === "/" ||
    ch === "\\" ||
    (FULLWIDTH_PUNCT_RE.test(ch) && !(ch in BALANCED_PAIRS) && ch !== "）" && ch !== "】")
  );
}

function scanBalancedGroup(text: string, start: number, openCh: string, closeCh: string): number {
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === openCh) {
      depth++;
      i++;
      continue;
    }
    if (ch === closeCh) {
      depth--;
      i++;
      if (depth === 0) return i > start + 2 ? i : start;
      continue;
    }
    if (isGroupStopChar(ch)) return start;
    i++;
  }
  return start;
}

/** 从段起点扫描路径原子（支持平衡 `()`/`[]`/`{}`/`（）`/`【】` 与词内撇号 `O'Brien`，不吞噬外层闭合定界符或扩展名后的中文正文）。 */
function scanPathToken(text: string, start: number, outerQuote?: string): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    const closePair = BALANCED_PAIRS[ch];
    if (closePair) {
      const closed = scanBalancedGroup(text, i, ch, closePair);
      if (closed > i) {
        i = closed;
        continue;
      }
      break;
    }
    if (
      ch === "'" &&
      outerQuote !== "'" &&
      i > start &&
      i + 1 < text.length &&
      !isPathStopChar(text[i + 1]!)
    ) {
      i++;
      continue;
    }
    if (isPathStopChar(ch)) break;
    // 若当前段已形成 `.ts` 等文件扩展名且紧跟汉字（如 `/home/a.ts的错误`），在汉字前停止以保留中文下文。
    if (
      (CJK_CHAR_RE.test(ch) || (ch === ":" && text[i + 1] === " ")) &&
      FILE_EXT_RE.test(text.slice(start, i))
    )
      break;
    i++;
  }
  return i;
}

function consumeSeparators(text: string, pos: number): number {
  let i = pos;
  while (i < text.length && (text[i] === "/" || text[i] === "\\")) i++;
  return i;
}

/**
 * 扫描文件系统绝对路径主体：
 * - 支持双反斜杠 JSON 转义分隔符（`C:\\Users\\...`）、空格/` - `/`,` 目录名（含 `node.js projects/`）与平衡括号；
 * - 允许末级文件名含有限非停用词空格并闭合于文件扩展名；
 * - 绝不跨空格吞噬后续英文正文、CLI 标志、`@scope/pkg` 或 `./relative`。
 */
export function scanFilesystemPath(
  text: string,
  start: number,
  outerQuote?: string,
): { end: number; slashCount: number; segments: string[] } {
  let pos = start;
  let lastEnd = start;
  let slashCount = 0;
  const segments: string[] = [];
  while (pos < text.length) {
    const tokenEnd = scanPathToken(text, pos, outerQuote);
    if (tokenEnd === pos) break;
    const segmentStart = pos;
    const segment = text.slice(pos, tokenEnd);
    pos = tokenEnd;
    lastEnd = pos;
    if (pos < text.length && (text[pos] === "/" || text[pos] === "\\")) {
      segments.push(segment);
      slashCount++;
      pos = consumeSeparators(text, pos);
      lastEnd = pos;
      continue;
    }
    if (pos < text.length && (text[pos] === " " || text[pos] === "," || text[pos] === ";")) {
      const segHasExt = FILE_EXT_RE.test(segment);
      let probe = pos;
      let bridged = false;
      let hasProseWord = false;
      let sawListPunct = false;
      for (let words = 0; words < 6 && probe < text.length; words++) {
        let nextStart = probe;
        if (text[nextStart] === "," || text[nextStart] === ";") {
          sawListPunct = true;
          nextStart++;
          if (text[nextStart] === " ") nextStart++;
        } else if (text[nextStart] === " ") {
          nextStart++;
        } else {
          break;
        }
        const first = text[nextStart];
        if (
          !first ||
          first === "@" ||
          first === "." ||
          first === "~" ||
          first === "/" ||
          first === "\\"
        )
          break;
        if (first === "-" && text[nextStart + 1] !== " ") break;
        const nextEnd =
          first === "-" && text[nextStart + 1] === " "
            ? nextStart + 1
            : scanPathToken(text, nextStart, outerQuote);
        if (nextEnd === nextStart) break;
        const word = text.slice(nextStart, nextEnd);
        if (
          /^[A-Za-z]:$/u.test(word) ||
          word.includes("://") ||
          /^(?:(?:jar:)?file|node):/iu.test(word)
        ) {
          break;
        }
        if (PATH_PROSE_STOPWORDS.has(word.toLowerCase())) {
          if (segHasExt) break;
          hasProseWord = true;
        }
        probe = nextEnd;
        if (probe < text.length && (text[probe] === "/" || text[probe] === "\\")) {
          segments.push(text.slice(segmentStart, probe));
          slashCount++;
          pos = consumeSeparators(text, probe);
          lastEnd = pos;
          bridged = true;
          break;
        }
        // “with” 可位于多词文件名中；必须有明确后缀才跨空格，末尾句点留给正文。
        if (!segHasExt && !sawListPunct && FILE_EXT_RE.test(word.replace(/[:.]$/u, ""))) {
          if (hasProseWord) break;
          segments.push(text.slice(segmentStart, probe));
          return { end: probe, slashCount, segments };
        }
      }
      if (bridged) continue;
    }
    segments.push(segment);
    break;
  }
  return { end: lastEnd, slashCount, segments };
}

export function findMatchingQuoteEnd(text: string, start: number, openQuote: string): number {
  const closeQuote = openQuote === "<" ? ">" : openQuote;
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\n" || ch === "\r" || ch === "\t") return -1;
    if (ch === closeQuote) {
      if (closeQuote === '"') {
        let bs = 0;
        for (let k = i - 1; k >= start && text[k] === "\\"; k--) bs++;
        if (bs % 2 === 1 && text.indexOf('"', i + 1) !== -1) {
          i++;
          continue;
        }
      }
      return i;
    }
    i++;
  }
  return -1;
}

export function scanGenericUri(text: string, start: number): number {
  let end = start;
  while (end < text.length) {
    const ch = text[end]!;
    const closePair = BALANCED_PAIRS[ch];
    if (closePair && (ch === "(" || ch === "[" || ch === "{")) {
      const closed = scanBalancedGroup(text, end, ch, closePair);
      if (closed > end) {
        end = closed;
        continue;
      }
      break;
    }
    if (/[\s"'`<>()[\]{}]/u.test(ch) || FULLWIDTH_PUNCT_RE.test(ch)) break;
    end++;
  }
  return end;
}
