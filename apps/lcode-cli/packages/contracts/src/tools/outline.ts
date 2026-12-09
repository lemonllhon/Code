// ============================================================
// Outline Tool - Zero-Spawn File Symbol Skeleton Extraction
// ============================================================

import { z } from "zod";
import type { ToolCallId, TraceId } from "../interfaces/shared.js";
import { toToolJsonSchema } from "./json-schema.js";

export const OUTLINE_TOOL_NAME = "Outline" as const;
export const OUTLINE_DEFAULT_MAX_SYMBOLS = 300;
export const OUTLINE_MAX_SYMBOLS_LIMIT = 2_000;

export const OutlineInputSchema = z
  .object({
    file_path: z
      .string()
      .min(1)
      .describe("Path to the source or documentation file to extract a symbol outline from"),
    max_symbols: z
      .number()
      .int()
      .min(1)
      .max(OUTLINE_MAX_SYMBOLS_LIMIT)
      .optional()
      .describe(`Maximum number of symbols to return (default ${OUTLINE_DEFAULT_MAX_SYMBOLS})`),
  })
  .strict();

export type OutlineInput = z.infer<typeof OutlineInputSchema>;

export const OutlineInputJsonSchema = toToolJsonSchema(OutlineInputSchema);

export const OutlineSymbolItemSchema = z
  .object({
    kind: z.string(),
    name: z.string(),
    signature: z.string(),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
  })
  .strict();

export type OutlineSymbolItem = z.infer<typeof OutlineSymbolItemSchema>;

export const OutlineOutputSchema = z
  .object({
    filePath: z.string(),
    language: z.string(),
    totalLines: z.number().int().nonnegative(),
    symbolCount: z.number().int().nonnegative(),
    truncated: z.boolean(),
    symbols: z.array(OutlineSymbolItemSchema),
  })
  .strict();

export type OutlineOutput = z.infer<typeof OutlineOutputSchema>;

export const OutlineOutputJsonSchema = toToolJsonSchema(OutlineOutputSchema);

export interface OutlineToolCall {
  id: ToolCallId;
  name: typeof OUTLINE_TOOL_NAME;
  input: OutlineInput;
  traceId: TraceId;
  startedAt: Date;
}

export interface OutlineToolResult {
  toolCallId: ToolCallId;
  output: OutlineOutput;
  traceId: TraceId;
  durationMs: number;
}
