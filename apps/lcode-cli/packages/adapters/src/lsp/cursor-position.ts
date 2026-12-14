import type { LspQuery } from "@lcode/contracts";

export class LspError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "LspError";
  }
}

export const lspUnavailableError = () =>
  new LspError(
    "unavailable",
    "No language server is available for this file. Use Outline, Grep or Read on the same target.",
  );
export const lspBusyError = () =>
  new LspError("busy", "Language servers are busy. Try again later.");
export const lspChangedError = () =>
  new LspError("source_changed", "The workspace changed during navigation. Read the file again.");

export function resolveCursorPosition(
  text: string,
  { line, character }: LspQuery["position"],
  symbolName?: string,
  explicitCharacter?: boolean,
): LspQuery["position"] {
  let current: string | undefined;
  if (Number.isSafeInteger(line) && line >= 0) {
    const newline = /\r\n|\r|\n/g;
    let index = 0;
    while (index < line && newline.exec(text)) index++;
    if (index === line) {
      const start = newline.lastIndex;
      current = text.slice(start, newline.exec(text)?.index);
    }
  }
  if (current === undefined) {
    throw new LspError(
      "invalid_position",
      "Read the file and place the cursor on a symbol using UTF-16 coordinates.",
    );
  }
  let targetCharacter = character;
  if (symbolName) {
    const exact: number[] = [];
    const checkLeft = /^[\p{ID_Continue}$]/u.test(symbolName);
    const checkRight = /[\p{ID_Continue}$]$/u.test(symbolName);
    for (
      let at = current.indexOf(symbolName);
      at !== -1;
      at = current.indexOf(symbolName, at + 1)
    ) {
      // 根因：旧实现存在 loose 子串回退且多处同名时不报错，导致行号偏移时 id 静默吸附到 void/width 并返回错误 ok。
      // 修复依据：仅接受完整 Unicode 标识符边界匹配；无精确匹配或存在多处歧义且无有效列提示时明确报 invalid_position。
      const beforeIsIdent =
        checkLeft && at > 0 && /[\p{ID_Continue}$]$/u.test(current.slice(0, at));
      const afterIsIdent =
        checkRight &&
        at + symbolName.length < current.length &&
        /^[\p{ID_Continue}$]/u.test(current.slice(at + symbolName.length));
      if (!beforeIsIdent && !afterIsIdent) exact.push(at);
    }
    if (!exact.length) {
      throw new LspError(
        "invalid_position",
        "Exact symbol not found on the given line. Read the file again.",
      );
    }
    if (exact.length === 1) {
      targetCharacter = exact[0]!;
    } else if (explicitCharacter === false) {
      // 根因：工具层将缺省列号转换为 0-based 第 0 列，导致行首同名符号（如 nameX.nameX;）误命中 containing 分支。
      // 修复依据：调用方未显式传入 character 时存在多处同名精确匹配必须直接拒绝，要求传入 1-based 列号消歧。
      throw new LspError(
        "invalid_position",
        "Multiple exact matches for symbol_name on this line; pass 1-based character to disambiguate.",
      );
    } else {
      const containing = exact.find((at) => character >= at && character <= at + symbolName.length);
      if (containing !== undefined) {
        targetCharacter = containing;
      } else if (character > 0 || explicitCharacter === true) {
        const ranked = [...exact].sort((a, b) => Math.abs(a - character) - Math.abs(b - character));
        if (Math.abs(ranked[0]! - character) === Math.abs(ranked[1]! - character)) {
          throw new LspError(
            "invalid_position",
            "Ambiguous symbol_name on the given line; pass 1-based character to disambiguate.",
          );
        }
        targetCharacter = ranked[0]!;
      } else {
        throw new LspError(
          "invalid_position",
          "Multiple exact matches for symbol_name on this line; pass 1-based character to disambiguate.",
        );
      }
    }
  }
  if (
    !Number.isSafeInteger(targetCharacter) ||
    targetCharacter < 0 ||
    targetCharacter > current.length ||
    (/[\uD800-\uDBFF]/u.test(current.charAt(targetCharacter - 1)) &&
      /[\uDC00-\uDFFF]/u.test(current.charAt(targetCharacter)))
  ) {
    throw new LspError(
      "invalid_position",
      "Read the file and place the cursor on a symbol using UTF-16 coordinates.",
    );
  }
  return { line, character: targetCharacter };
}
