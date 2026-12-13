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
  })
  .strict();

const validPosition = ({ operation, line, character, symbol_name, query }: z.infer<typeof cursor>) => {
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

export const LspInputSchema = cursor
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
export const LspInputJsonSchema = toToolJsonSchema(LspInputSchema);
