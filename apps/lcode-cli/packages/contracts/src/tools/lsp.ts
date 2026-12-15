import { z } from "zod";
import { lspOperations } from "@lcode/shared";
import { toToolJsonSchema } from "./json-schema.js";

const cursor = z
  .object({
    operation: z.enum(lspOperations),
    line: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("1-based line. Required for position queries."),
    character: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("1-based UTF-16 column. Optional when symbol_name is provided on the same line."),
    symbol_name: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .optional()
      .describe("Optional symbol identifier on the given line to snap the cursor column."),
    query: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .optional()
      .describe("Symbol search text. Required for workspaceSymbol."),
    offset: z
      .number()
      .int()
      .min(0)
      .max(10000)
      .optional()
      .describe("0-based item offset to paginate truncated symbols, locations, or diagnostics."),
  })
  .strict();

const validPosition = ({
  operation,
  line,
  character,
  symbol_name,
  query,
}: z.infer<typeof cursor>) => {
  if (operation === "diagnostics" || operation === "documentSymbol") {
    return (
      line === undefined &&
      character === undefined &&
      symbol_name === undefined &&
      query === undefined
    );
  }
  if (operation === "workspaceSymbol") {
    return (
      typeof query === "string" &&
      query.length > 0 &&
      line === undefined &&
      character === undefined &&
      symbol_name === undefined
    );
  }
  return (
    line !== undefined &&
    (character !== undefined || symbol_name !== undefined) &&
    query === undefined
  );
};

const LspJsonBaseSchema = cursor
  .extend({
    file_path: z
      .string()
      .min(1)
      .max(32768)
      .describe("Source file in the selected workspace (anchor file for workspaceSymbol)."),
    additional_queries: z
      .array(cursor.refine(validPosition))
      .min(1)
      .max(7)
      .optional()
      .describe("Further semantic lookups in the same file, returned in order."),
    compact: z
      .boolean()
      .optional()
      .describe(
        "Limit each result to 12 locations or diagnostics, or 1024 characters of hover text.",
      ),
  })
  .refine(validPosition);

const LSP_OPTIONAL_KEYS = [
  "line",
  "character",
  "symbol_name",
  "query",
  "offset",
  "compact",
] as const;

function normalizeLspCursorRecord(
  record: Record<string, unknown>,
  stripItemCompact: boolean,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...record };
  for (const key of LSP_OPTIONAL_KEYS) {
    if (next[key] === null) delete next[key];
  }
  if (stripItemCompact && typeof next.compact === "boolean") {
    delete next.compact;
  }
  if (
    (next.operation === "diagnostics" || next.operation === "documentSymbol") &&
    next.symbol_name === undefined &&
    next.query === undefined
  ) {
    delete next.line;
    delete next.character;
  }
  return next;
}

function normalizeLspRuntimeInput(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const next = normalizeLspCursorRecord(raw as Record<string, unknown>, false);
  if (
    next.additional_queries === null ||
    (Array.isArray(next.additional_queries) && next.additional_queries.length === 0)
  ) {
    delete next.additional_queries;
  } else if (Array.isArray(next.additional_queries)) {
    next.additional_queries = next.additional_queries.map((item) =>
      typeof item === "object" && item !== null && !Array.isArray(item)
        ? normalizeLspCursorRecord(item as Record<string, unknown>, true)
        : item,
    );
  }
  return next;
}

export const LspInputSchema = z.preprocess(normalizeLspRuntimeInput, LspJsonBaseSchema);
export const LspInputJsonSchema = toToolJsonSchema(LspJsonBaseSchema);
