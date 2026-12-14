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
  "with",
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

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const FULLWIDTH_PUNCT_RE = /[\u3000-\u303F\uFF00-\uFFEF]/u;
const FILE_EXT_RE = /\.[a-z][a-z0-9]{0,7}$/iu;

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
    if (isPathStopChar(ch)) return start;
    i++;
  }
  return start;
}

/** 从段起点扫描一个路径原子（允许内部平衡 `(x86)` 与 `[group]`/`[[...slug]]`，不吞噬外层闭合括号或紧随扩展名后的中文正文）。 */
function scanPathToken(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "(") {
      const closed = scanBalancedGroup(text, i, "(", ")");
      if (closed > i) {
        i = closed;
        continue;
      }
      break;
    }
    if (ch === "[") {
      const closed = scanBalancedGroup(text, i, "[", "]");
      if (closed > i) {
        i = closed;
        continue;
      }
      break;
    }
    if (isPathStopChar(ch)) break;
    // 若当前段已形成 `.ts` 等文件扩展名且紧跟汉字（如 `/home/a.ts的错误`），在汉字前停止以保留中文下文。
    if (CJK_CHAR_RE.test(ch) && FILE_EXT_RE.test(text.slice(start, i))) break;
    i++;
  }
  return i;
}

/**
 * 扫描文件系统绝对路径主体：
 * - 允许目录名含空格（直达下一 `/` 或 `\`，如 `Program Files (x86)/`、`project name/`）；
 * - 允许末级文件名含有限非停用词空格并闭合于文件扩展名（如 `/tmp/my secret document.txt`）；
 * - 绝不跨空格吞噬后续英文正文、`@scope/pkg` 或 `./relative`。
 */
function scanFilesystemPath(text: string, start: number): { end: number; sawSlash: boolean } {
  let pos = start;
  let lastEnd = start;
  let sawSlash = false;
  while (pos < text.length) {
    const tokenEnd = scanPathToken(text, pos);
    if (tokenEnd === pos) break;
    const segment = text.slice(pos, tokenEnd);
    pos = tokenEnd;
    lastEnd = pos;
    if (pos < text.length && (text[pos] === "/" || text[pos] === "\\")) {
      sawSlash = true;
      pos++;
      lastEnd = pos;
      continue;
    }
    if (pos < text.length && text[pos] === " " && !FILE_EXT_RE.test(segment)) {
      let probe = pos;
      let bridged = false;
      let hasProseWord = false;
      for (let words = 0; words < 5 && probe < text.length && text[probe] === " "; words++) {
        const nextStart = probe + 1;
        const first = text[nextStart];
        if (!first || first === "@" || first === "." || first === "-") break;
        const nextEnd = scanPathToken(text, nextStart);
        if (nextEnd === nextStart) break;
        const word = text.slice(nextStart, nextEnd);
        // Research and Development/ 等目录中也有停用词。延后判断，只有后续分隔符
        // 证实目录边界时才跨过停用词，不把 "in editor.ts" 等正文并入文件名。
        if (PATH_PROSE_STOPWORDS.has(word.toLowerCase())) hasProseWord = true;
        probe = nextEnd;
        if (probe < text.length && (text[probe] === "/" || text[probe] === "\\")) {
          sawSlash = true;
          pos = probe + 1;
          lastEnd = pos;
          bridged = true;
          break;
        }
        if (FILE_EXT_RE.test(word)) {
          if (hasProseWord) break;
          pos = probe;
          lastEnd = pos;
          bridged = true;
          break;
        }
      }
      if (bridged) continue;
    }
    break;
  }
  return { end: lastEnd, sawSlash };
}

/** 仅脱敏绝对路径、UNC 路径与带协议 URI 片段，保留相对路径、scoped 包名、XML/JSX 闭合标签、普通中文斜杠词与后续正文。 */
export function redactLspDiagnosticText(
  value: string,
  isLabel = false,
): { text: string; redacted: boolean } {
  // 根因：此前 `(?<![\p{L}...])` 将中文字符视为标识符前缀导致 `找不到/home/...` 漏检，`[`/`]` 终止符截断 `[group]`，且未桥接多词空格文件名。
  // 修复依据：仅排除 ASCII 标识符/包名前缀字符；中文紧邻 `/` 时要求具备多段斜杠或文件扩展名以保留 `输入/输出`；支持平衡 `[...]` 与末级带后缀空格文件名。
  const startPattern =
    /(?:jar:)?[a-z][a-z\d+.-]*:\/\/|\\\\[^\s"'`<>()[\]{},;/\\]+[/\\]|(?<![A-Za-z0-9_@.-])[a-z]:[/\\]|(?<![A-Za-z0-9_@.-])\/(?![/*\s"'`<>()[\]{}])/giu;
  let cursor = 0;
  let out = "";
  let redacted = false;
  for (let match = startPattern.exec(value); match; match = startPattern.exec(value)) {
    const matchStart = match.index;
    const prefix = match[0];
    let end = matchStart + prefix.length;
    if (prefix.includes("://")) {
      while (
        end < value.length &&
        !/[\s"'`<>()[\]{}]/u.test(value[end]!) &&
        !FULLWIDTH_PUNCT_RE.test(value[end]!)
      ) {
        end++;
      }
    } else {
      const scanned = scanFilesystemPath(value, end);
      end = scanned.end;
      if (prefix === "/" && matchStart > 0) {
        const prev = value[matchStart - 1]!;
        // `<` 后单段 `/tag` 为 XML/JSX 闭合标签（如 `</summary>`）；汉字后单段无扩展名 `/词` 为中文并列词（如 `输入/输出`）。
        if (prev === "<" && !scanned.sawSlash) {
          startPattern.lastIndex = matchStart + 1;
          continue;
        }
        // 全中文目录不具备 ASCII 前缀，末段文件扩展名仍可消歧；不能仅因
        // 并列词中出现第二个斜杠就把“输入/输出与启用/禁用”当成路径。
        if (
          CJK_CHAR_RE.test(prev) &&
          !FILE_EXT_RE.test(value.slice(matchStart + 1, end).replace(/\.$/u, "")) &&
          (!scanned.sawSlash || !/[A-Za-z0-9_.-]/u.test(value[matchStart + 1] ?? ""))
        ) {
          startPattern.lastIndex = matchStart + 1;
          continue;
        }
      }
    }
    while (
      end > matchStart + prefix.length + 1 &&
      value[end - 1] === "." &&
      !/[/\\.]/u.test(value[end - 2]!)
    ) {
      end--;
    }
    if (isLabel) return { text: "[path redacted]", redacted: true };
    out += value.slice(cursor, matchStart) + "[path redacted]";
    cursor = end;
    redacted = true;
    startPattern.lastIndex = end;
  }
  if (!redacted) return { text: value, redacted: false };
  return { text: out + value.slice(cursor), redacted: true };
}

export type LspSymbolResolutionOutcome =
  | { ok: true; character: number }
  | { ok: false; message: string };

/**
 * 在单行 UTF-16 文本内对 symbolName 做完整 Unicode 标识符边界匹配与列消歧（本地适配器与跨版本远端路由共享单一事实源）。
 */
export function resolveLspLineSymbolCharacter(
  lineText: string,
  character: number,
  symbolName?: string,
  explicitCharacter?: boolean,
): LspSymbolResolutionOutcome {
  let targetCharacter = character;
  if (symbolName) {
    const exact: number[] = [];
    const checkLeft = /^[\p{ID_Continue}$]/u.test(symbolName);
    const checkRight = /[\p{ID_Continue}$]$/u.test(symbolName);
    for (
      let at = lineText.indexOf(symbolName);
      at !== -1;
      at = lineText.indexOf(symbolName, at + 1)
    ) {
      const beforeIsIdent =
        checkLeft && at > 0 && /[\p{ID_Continue}$]$/u.test(lineText.slice(0, at));
      const afterIsIdent =
        checkRight &&
        at + symbolName.length < lineText.length &&
        /^[\p{ID_Continue}$]/u.test(lineText.slice(at + symbolName.length));
      if (!beforeIsIdent && !afterIsIdent) exact.push(at);
    }
    if (!exact.length) {
      return {
        ok: false,
        message: "Exact symbol not found on the given line. Read the file again.",
      };
    }
    if (exact.length === 1) {
      targetCharacter = exact[0]!;
    } else if (explicitCharacter === false) {
      return {
        ok: false,
        message:
          "Multiple exact matches for symbol_name on this line; pass 1-based character to disambiguate.",
      };
    } else {
      const containing = exact.find((at) => character >= at && character <= at + symbolName.length);
      if (containing !== undefined) {
        targetCharacter = containing;
      } else if (character > 0 || explicitCharacter === true) {
        const ranked = [...exact].sort((a, b) => Math.abs(a - character) - Math.abs(b - character));
        if (Math.abs(ranked[0]! - character) === Math.abs(ranked[1]! - character)) {
          return {
            ok: false,
            message:
              "Ambiguous symbol_name on the given line; pass 1-based character to disambiguate.",
          };
        }
        targetCharacter = ranked[0]!;
      } else {
        return {
          ok: false,
          message:
            "Multiple exact matches for symbol_name on this line; pass 1-based character to disambiguate.",
        };
      }
    }
  }
  if (
    !Number.isSafeInteger(targetCharacter) ||
    targetCharacter < 0 ||
    targetCharacter > lineText.length ||
    (/[\uD800-\uDBFF]/u.test(lineText.charAt(targetCharacter - 1)) &&
      /[\uDC00-\uDFFF]/u.test(lineText.charAt(targetCharacter)))
  ) {
    return {
      ok: false,
      message: "Read the file and place the cursor on a symbol using UTF-16 coordinates.",
    };
  }
  return { ok: true, character: targetCharacter };
}
