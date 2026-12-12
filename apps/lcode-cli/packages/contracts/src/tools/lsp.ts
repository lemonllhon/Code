import { z } from "zod";
import { lspOperations } from "@lcode/shared";
import { toToolJsonSchema } from "./json-schema.js";
export const LspInputSchema = z
  .object({
    operation: z.enum(lspOperations),
    file_path: z.string().min(1).max(32768).describe("Source file in the selected workspace."),
    line: z.number().int().positive().describe("1-based line."),
    character: z.number().int().positive().describe("1-based UTF-16 column within the line."),
  })
  .strict();
export const LspInputJsonSchema = toToolJsonSchema(LspInputSchema);
