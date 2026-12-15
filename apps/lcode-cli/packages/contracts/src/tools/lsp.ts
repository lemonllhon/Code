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
      .describe(
        "Search text for workspaceSymbol. Use tailwind for standalone hover, diagnostics or goToDefinition on static classes or enumerable Vue bindings.",
      ),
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
      (query === undefined || (operation === "diagnostics" && query === "tailwind"))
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
    (query === undefined ||
      (query === "tailwind" && (operation === "hover" || operation === "goToDefinition")))
  );
};

const standalone = new Set([
  "goToDeclaration",
  "signatureHelp",
  "listMembers",
  "previewRename",
  "codeActions",
  "workspaceDiagnostics",
]);
const LspJsonBaseSchema = cursor
  .extend({
    file_path: z
      .string()
      .min(1)
      .max(32768)
      .describe("Source file in the selected workspace (anchor file for workspaceSymbol)."),
    new_name: z
      .string()
      .regex(/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u)
      .max(128)
      .optional(),
    action: z.number().int().min(1).max(5).optional().describe("1-based quick fix to preview"),
    prefix: z.string().trim().min(1).max(128).optional(),
    files: z.array(z.string().min(1).max(1024)).min(1).max(20).optional(),
    baseline: z
      .strictObject({
        files: z.array(z.string().min(1).max(1024)).max(200),
        items: z
          .array(
            z.object({
              file_path: z.string().max(1024),
              source: z.string().max(80).optional(),
              code: z.string().max(80).optional(),
              severity: z.number().int().min(1).max(4),
              message: z.string().max(1024),
            }),
          )
          .max(100),
      })
      .optional()
      .describe("Legacy only. Omit for automatic comparison with the last verified scan."),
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
  .refine((input) => {
    const op = input.operation;
    if (
      (input.additional_queries && input.query === "tailwind" && op !== "workspaceSymbol") ||
      input.additional_queries?.some(
        (q) =>
          standalone.has(q.operation) ||
          (q.query === "tailwind" && q.operation !== "workspaceSymbol"),
      ) ||
      (standalone.has(op) && input.additional_queries)
    )
      return false;
    if (
      (op === "previewRename") !== (input.new_name !== undefined) ||
      (input.action !== undefined && op !== "codeActions") ||
      (input.prefix !== undefined && op !== "listMembers")
    )
      return false;
    if (op === "workspaceDiagnostics")
      return (
        input.query === undefined &&
        (input.line === undefined
          ? input.character === undefined && !input.symbol_name
          : !input.files && validPosition(input))
      );
    if (input.files || input.baseline) return false;
    if (
      standalone.has(op) &&
      op !== "goToDeclaration" &&
      (input.character === undefined || input.symbol_name || input.offset !== undefined)
    )
      return false;
    return validPosition(input);
  });

const LSP_OPTIONAL_KEYS = [
  "line",
  "character",
  "symbol_name",
  "query",
  "offset",
  "compact",
  "action",
  "new_name",
  "prefix",
  "files",
  "baseline",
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
