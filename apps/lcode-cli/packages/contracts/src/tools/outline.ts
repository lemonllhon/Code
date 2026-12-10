// ============================================================
// Outline Tool - Zero-Spawn File Symbol Skeleton Extraction
// ============================================================

import { z } from "zod";
import type { ToolCallId, TraceId } from "../interfaces/shared.js";
import { toToolJsonSchema } from "./json-schema.js";

export const OUTLINE_TOOL_NAME = "Outline" as const;
export const OUTLINE_DEFAULT_MAX_SYMBOLS = 300;
export const OUTLINE_MAX_SYMBOLS_LIMIT = 2_000;

export const OutlineInputObjectSchema = z
  .object({
    file_path: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Path to a source/doc file (for full file symbol skeleton) or directory scope (when searching definitions with `query`)",
      ),
    query: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Optional symbol name query (e.g. `DaemonExecutionAdapter` or `runBatch`) to search symbol definitions across a file or directory",
      ),
    kind: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Optional symbol kind filter (e.g. `function`, `class`, `interface`, `type`, `method`, `struct`, `enum`, `trait`)",
      ),
    glob: z
      .string()
      .min(1)
      .optional()
      .describe("Optional glob filter when searching symbol definitions across a directory (e.g. `**/*.ts`)"),
    max_symbols: z
      .number()
      .int()
      .min(1)
      .max(OUTLINE_MAX_SYMBOLS_LIMIT)
      .optional()
      .describe(`Maximum number of symbols to return (default ${OUTLINE_DEFAULT_MAX_SYMBOLS})`),
  })
  .strict();

export const OutlineInputSchema = OutlineInputObjectSchema;

export type OutlineInput = z.infer<typeof OutlineInputSchema>;

export const OutlineInputJsonSchema = toToolJsonSchema(OutlineInputObjectSchema);

export const OutlineSymbolItemSchema = z
  .object({
    filePath: z.string().optional(),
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
    scannedFiles: z.number().int().nonnegative().optional(),
    query: z.string().optional(),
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
