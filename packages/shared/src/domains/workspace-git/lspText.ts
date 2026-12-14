import {
  CJK_CHAR_RE,
  FILE_EXT_RE,
  findMatchingQuoteEnd,
  scanFilesystemPath,
  scanGenericUri,
} from "./lspPathScan.js";

const QUOTED_PROSE_AFTER_EXT_RE =
  /\.[a-z][a-z0-9+_#-]{0,11}(?::\d+){0,2}\s+(?:is|are|was|were|uses|from|in|not|cannot|failed|missing|error|expected|found|at|on|and|or)\b/iu;

const OPEN_QUOTE_DELIMITERS = "\"'`<";

/** 仅脱敏绝对路径、UNC/根相对路径、波浪号路径、编译器路径标志与 URI，保留相对路径、注释、XML 闭合标签与中文并列词。 */
export function redactLspDiagnosticText(
  value: string,
  isLabel = false,
): { text: string; redacted: boolean } {
  // 根因：此前未覆盖 file:/ 与含空格/括号的 file://、编译器 -I/-L/-F/-isystem、~user/、Windows 根相对路径、
  // 引号内无后缀多词路径、O'Brien/{tenant}/node.js projects/ 等特殊字符及中文无后缀多段路径，且误伤 `//comment`。
  // 修复依据：统一按上下文边界（引号定界 + 标志前缀 + URI/文件系统扫描）解析并在 POSIX 分支排除 `//` 前缀。
  const startPattern =
    /(?<=^|[\s"'`(=,;])(-(?:I|L|F|isystem|iquote|idirafter))(?=[a-z]:[/\\]|\/|~(?:[A-Za-z0-9._-]{1,32})?[/\\]|\\\\)|(?:jar:)?file:\/(?:\/\/?)?|(?:jar:)?[a-z][a-z\d+.-]*:\/\/|\\{2,4}[^\s"'`<>()[\]{},;/\\]+[/\\]+|(?<![A-Za-z0-9_@.-])~(?:[A-Za-z0-9._-]{1,32})?[/\\]+|(?<![A-Za-z0-9_@.-])[a-z]:[/\\]+|(?<![A-Za-z0-9_@./-])\/(?![/*\s"'`<>()[\]{}])|(?<![A-Za-z0-9_@.\\-])\\(?![\s"'`<>()[\]{},;/\\])/giu;
  let cursor = 0;
  let out = "";
  let redacted = false;
  for (let match = startPattern.exec(value); match; match = startPattern.exec(value)) {
    const matchStart = match.index;
    const flagPrefix = match[1] ?? "";
    const pathStart = matchStart + flagPrefix.length;
    const prefix = flagPrefix ? "" : match[0];
    const openQuote =
      matchStart > 0 && OPEN_QUOTE_DELIMITERS.includes(value[matchStart - 1]!)
        ? value[matchStart - 1]!
        : undefined;
    const isFileUri = /^(?:jar:)?file:\//iu.test(prefix);
    const isGenericUri = !isFileUri && prefix.includes("://");
    let end = matchStart + match[0].length;
    if (flagPrefix) {
      const rest = value.slice(pathStart);
      const subPrefix =
        /^(?:\\{2,4}[^\s"'`<>()[\]{},;/\\]+[/\\]+|~(?:[A-Za-z0-9._-]{1,32})?[/\\]+|[a-z]:[/\\]+|\/+)/iu.exec(
          rest,
        )?.[0] ?? "";
      end = pathStart + subPrefix.length;
    }

    const quoteClose =
      openQuote !== undefined ? findMatchingQuoteEnd(value, pathStart, openQuote) : -1;
    const insideQuote = quoteClose > pathStart ? value.slice(pathStart, quoteClose) : undefined;
    const isXmlCloseTag =
      openQuote === "<" &&
      prefix === "/" &&
      insideQuote !== undefined &&
      !/[/\\]/u.test(insideQuote.slice(1)) &&
      !FILE_EXT_RE.test(insideQuote.slice(1));
    if (isXmlCloseTag) {
      startPattern.lastIndex = matchStart + 1;
      continue;
    }

    const useQuotedSpan =
      insideQuote !== undefined &&
      !insideQuote.includes(": ") &&
      !QUOTED_PROSE_AFTER_EXT_RE.test(insideQuote) &&
      (prefix !== "\\" ||
        (insideQuote.slice(1).includes("\\") &&
          (insideQuote.slice(1).split("\\")[0]?.length ?? 0) >= 2));

    if (useQuotedSpan) {
      end = quoteClose;
    } else if (isGenericUri) {
      end = scanGenericUri(value, end);
    } else {
      const scanned = scanFilesystemPath(value, end, openQuote);
      end = scanned.end;
      if (prefix === "\\") {
        const firstSeg = scanned.segments[0] ?? "";
        if (scanned.slashCount === 0 || firstSeg.length < 2) {
          startPattern.lastIndex = matchStart + 1;
          continue;
        }
      }
      if (prefix === "/" && matchStart > 0) {
        const prev = value[matchStart - 1]!;
        if (prev === "<" && scanned.slashCount === 0) {
          startPattern.lastIndex = matchStart + 1;
          continue;
        }
        if (CJK_CHAR_RE.test(prev)) {
          const hasExt = FILE_EXT_RE.test(value.slice(matchStart + 1, end).replace(/\.$/u, ""));
          const asciiMultiSeg =
            scanned.slashCount >= 1 && /[A-Za-z0-9_.-]/u.test(value[matchStart + 1] ?? "");
          const cjkMultiDir =
            scanned.slashCount >= 2 &&
            scanned.segments.length >= 3 &&
            scanned.segments.slice(0, 2).every((seg) => seg.length >= 2);
          if (!hasExt && !asciiMultiSeg && !cjkMultiDir) {
            startPattern.lastIndex = matchStart + 1;
            continue;
          }
        }
      }
    }
    if (!useQuotedSpan) {
      while (end > pathStart + 1 && value[end - 1] === "." && !/[/\\.]/u.test(value[end - 2]!)) {
        end--;
      }
    }
    if (isLabel) return { text: "[path redacted]", redacted: true };
    out += value.slice(cursor, matchStart) + flagPrefix + "[path redacted]";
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
