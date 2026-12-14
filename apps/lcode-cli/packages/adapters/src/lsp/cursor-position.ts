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
