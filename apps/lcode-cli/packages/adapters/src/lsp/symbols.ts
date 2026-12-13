import type { LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { isRecord, LocationResults, LspError, malformed } from "./documents.js";

const MAX_NAME_LENGTH = 256;
const MAX_SYMBOL_DEPTH = 16;
const SYMBOL_KINDS: Record<number, string> = {
  1: "file",
  2: "module",
  3: "namespace",
  4: "package",
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  15: "string",
  16: "number",
  17: "boolean",
  18: "array",
  19: "object",
  20: "key",
  21: "null",
  22: "enumMember",
  23: "struct",
  24: "event",
  25: "operator",
  26: "typeParameter",
};

function supported(provider: unknown) {
  return provider === true || isRecord(provider);
}

function sanitizeName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // 过滤路径式名称和控制字符，避免将宿主机路径带入模型输出。
  if (/[/\u005c\p{Cc}]/u.test(value)) return undefined;
  const trimmed = value
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .replace(/[\uD800-\uDBFF]$/u, "");
  return trimmed || undefined;
}

function symbolKind(value: unknown): string | undefined {
  return typeof value === "number" ? SYMBOL_KINDS[value] : undefined;
}

export async function queryDocumentSymbols(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  uri: string,
  root: string,
  signal: AbortSignal,
): Promise<LspResult> {
  signal.throwIfAborted();
  if (!supported(caps.documentSymbolProvider))
    throw new LspError(
      "unsupported_operation",
      "The selected language server does not support this operation.",
    );
  const value = await connection.request(
    "textDocument/documentSymbol",
    { textDocument: { uri } },
    signal,
  );
  const results = new LocationResults(root, signal);
  if (value === null) return results.finish("documentSymbol");
  if (!Array.isArray(value)) return malformed();

  async function walk(items: unknown[], prefix: string, depth: number) {
    if (depth > MAX_SYMBOL_DEPTH) {
      results.reasons.add("request_limit");
      return;
    }
    for (const item of results.scan(items)) {
      if (!isRecord(item)) return malformed();
      const baseName = sanitizeName(item.name);
      const fullName =
        baseName && prefix ? `${prefix}.${baseName}`.slice(0, MAX_NAME_LENGTH) : baseName;
      const kind = symbolKind(item.kind);
      if ("selectionRange" in item) {
        const location = await results.resolve(uri, item.selectionRange);
        if (location) {
          results.add({
            ...location,
            ...(fullName ? { name: fullName } : {}),
            ...(kind ? { kind } : {}),
          });
        }
        if (Array.isArray(item.children) && item.children.length && results.canRequest()) {
          await walk(item.children, fullName ?? prefix, depth + 1);
        }
      } else if (isRecord(item.location)) {
        const location = await results.resolve(item.location.uri, item.location.range);
        if (location) {
          results.add({
            ...location,
            ...(fullName ? { name: fullName } : {}),
            ...(kind ? { kind } : {}),
          });
        }
      } else {
        return malformed();
      }
    }
  }

  await walk(value, "", 0);
  return results.finish("documentSymbol");
}

const ZERO_RANGE = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

export async function queryWorkspaceSymbols(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  query: string,
  root: string,
  signal: AbortSignal,
): Promise<LspResult> {
  signal.throwIfAborted();
  if (!supported(caps.workspaceSymbolProvider))
    throw new LspError(
      "unsupported_operation",
      "The selected language server does not support this operation.",
    );
  const value = await connection.request("workspace/symbol", { query }, signal);
  const results = new LocationResults(root, signal);
  if (value === null) return results.finish("workspaceSymbol");
  if (!Array.isArray(value)) return malformed();
  for (const item of results.scan(value)) {
    if (!isRecord(item) || typeof item.name !== "string" || !isRecord(item.location))
      return malformed();
    const span = "range" in item.location ? item.location.range : ZERO_RANGE;
    const location = await results.resolve(item.location.uri, span);
    if (!location) continue;
    const name = sanitizeName(item.name);
    const kind = symbolKind(item.kind);
    results.add({
      ...location,
      ...(name ? { name } : {}),
      ...(kind ? { kind } : {}),
    });
  }
  return results.finish("workspaceSymbol");
}
