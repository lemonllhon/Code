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
      .describe("1-based line. Required unless diagnostics."),
    character: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("1-based UTF-16 column. Required unless diagnostics."),
  })
  .strict();
const validPosition = ({ operation, line, character }: z.infer<typeof cursor>) =>
  (line !== undefined && character !== undefined) ||
  (operation === "diagnostics" && line === undefined && character === undefined);
export const LspInputSchema = cursor
  .extend({
    file_path: z.string().min(1).max(32768).describe("Source file in the selected workspace."),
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
