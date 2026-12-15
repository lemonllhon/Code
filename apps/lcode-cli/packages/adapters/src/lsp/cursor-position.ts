import type { LspQuery } from "@lcode/contracts";
import { resolveLspLineSymbolCharacter } from "@lcode/shared";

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

export const CURSOR_FREE_OPS = new Set(["diagnostics", "documentSymbol", "workspaceSymbol"]);
export const RECOVERABLE_ITEM_CODES = new Set([
  "unsupported_operation",
  "invalid_position",
  "busy",
  "server_error",
]);
const NON_FATAL_REQUEST_CODES = new Set([
  "unsupported_operation",
  "invalid_position",
  "server_error",
]);

/**
 * 修复依据：JSON-RPC 正常帧返回的请求级业务错误（server_error / unsupported_operation / invalid_position）
 * 已在 queryDocument/queryDocumentBatch finally 中完成 didClose 且传输流健康，严禁误杀复用中的热语言服务进程。
 */
export function isNonFatalSlotRequestError(
  error: unknown,
  hasConnectionFailure: boolean,
  loadedGeneration: number,
  generation: number,
): boolean {
  return (
    error instanceof LspError &&
    NON_FATAL_REQUEST_CODES.has(error.code) &&
    !hasConnectionFailure &&
    loadedGeneration === generation
  );
}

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
  const outcome = resolveLspLineSymbolCharacter(current, character, symbolName, explicitCharacter);
  if (!outcome.ok) throw new LspError("invalid_position", outcome.message);
  return { line, character: outcome.character };
}
