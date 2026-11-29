import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";
import { cappedResultSize } from "./result-budget.js";

export const READ_SESSION_CONTEXT_TOOL_NAME = "ReadSessionContext";
export const READ_SESSION_CONTEXT_DEFAULT_MAX_TOKENS = 6000;
export const READ_SESSION_CONTEXT_MAX_TOKENS = 12000;

const SESSION_ID_PATTERN = /^sess_[A-Za-z0-9._-]+$/;
const MAX_ARCHIVED_TOOL_RESULTS = 8;
const MIN_ARCHIVED_PAGE_TOKENS = 32;
export const MAX_ARCHIVED_TOOL_RESULT_ID_CHARACTERS = 512;
const MAX_ARCHIVED_TOOL_RESULT_LINES = 5_000;

export const ReadSessionContextStrategySchema = z.enum(["relevant", "handoff"]);

export const ReadSessionContextInputSchema = z
  .object({
    sessionId: z
      .string()
      .regex(SESSION_ID_PATTERN, "Session id must use the sess_* format.")
      .describe("Target persisted LCode session ID. Use sessionId alone to identify the target."),
    query: z
      .string()
      .min(1)
      .max(4000)
      .describe(
        "Focused natural-language description of the context needed from the target session.",
      ),
    strategy: ReadSessionContextStrategySchema.optional()
      .default("relevant")
      .describe(
        "Use relevant for focused retrieval, or handoff for a bounded continuation summary.",
      ),
    maxTokens: cappedResultSize(READ_SESSION_CONTEXT_MAX_TOKENS)
      .optional()
      .describe(
        `Approximate output tokens, capped at ${READ_SESSION_CONTEXT_MAX_TOKENS}. Exact archive pages require at least ${MIN_ARCHIVED_PAGE_TOKENS}.`,
      ),
    persistCapsule: z
      .boolean()
      .optional()
      .describe(
        "Explicitly save this handoff summary as provenance for the current accepted user turn. Never saves another session's task state.",
      ),
    capsuleId: z
      .string()
      .regex(/^capsule_[a-f0-9]{32}$/)
      .optional()
      .describe(
        "Reuse a previously saved capsule belonging to the current target session; source scope and content are checked again.",
      ),
    toolResults: z
      .array(
        z
          .object({
            toolCallId: z.string().min(1).max(MAX_ARCHIVED_TOOL_RESULT_ID_CHARACTERS),
            contentHash: z.string().regex(/^[a-f0-9]{64}$/),
            startLine: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
            startColumn: z
              .number()
              .int()
              .positive()
              .max(Number.MAX_SAFE_INTEGER)
              .optional()
              .describe(
                "One-based UTF-16 column within startLine. Use the continuation position returned by a truncated archived result.",
              ),
            maxLines: cappedResultSize(MAX_ARCHIVED_TOOL_RESULT_LINES)
              .optional()
              .describe(`Page lines, capped at ${MAX_ARCHIVED_TOOL_RESULT_LINES}.`),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_ARCHIVED_TOOL_RESULTS)
      .optional()
      .describe(
        "Read exact archived tool outputs by references supplied by context compaction. Batch related references in one call; no summary model is used. Hash and active workspace/branch scope are checked. Use Read for current file contents.",
      ),
  })
  .strict()
  .refine(
    (input) => (!input.persistCapsule && !input.capsuleId) || input.strategy === "handoff",
    "Capsules require the handoff strategy.",
  )
  .refine(
    (input) => !(input.persistCapsule && input.capsuleId),
    "Read an existing capsule or generate a new one, not both.",
  )
  .refine(
    (input) =>
      !input.toolResults ||
      (input.strategy === "relevant" && !input.persistCapsule && !input.capsuleId),
    "Archived tool outputs require relevant strategy without capsules.",
  )
  .refine(
    (input) =>
      !input.toolResults ||
      input.maxTokens === undefined ||
      input.maxTokens >= MIN_ARCHIVED_PAGE_TOKENS,
    "Exact archive pages require maxTokens of at least 32.",
  );

export type ReadSessionContextInput = z.infer<typeof ReadSessionContextInputSchema>;

export const ReadSessionContextInputJsonSchema = toToolJsonSchema(ReadSessionContextInputSchema);

export const ReadSessionContextReferenceSchema = z
  .object({
    messageId: z.string(),
    partId: z.string().optional(),
    index: z.number().int().nonnegative().optional(),
    role: z.enum(["user", "assistant"]).optional(),
    reason: z.string().optional(),
  })
  .strict();

export type ReadSessionContextReference = z.infer<typeof ReadSessionContextReferenceSchema>;

export const ReadSessionContextOutputSchema = z
  .object({
    status: z.enum(["success", "not_found", "failed"]),
    sessionId: z.string(),
    title: z.string().optional(),
    directory: z.string().optional(),
    path: z.string().optional(),
    strategy: ReadSessionContextStrategySchema,
    query: z.string(),
    source: z.enum(["lite", "local", "fallback", "none", "capsule"]),
    content: z.string(),
    maxTokens: z.number().int().positive().optional(),
    archivePage: z.literal(true).optional(),
    messageCount: z.number().int().nonnegative(),
    selectedMessageCount: z.number().int().nonnegative().optional(),
    truncated: z.boolean(),
    error: z.string().optional(),
    references: z.array(ReadSessionContextReferenceSchema).optional(),
    sourceVersion: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    sourceBoundaryMessageId: z.string().optional(),
    capsuleId: z
      .string()
      .regex(/^capsule_[a-f0-9]{32}$/)
      .optional(),
  })
  .strict();

export type ReadSessionContextOutput = z.infer<typeof ReadSessionContextOutputSchema>;

export const ReadSessionContextOutputJsonSchema = toToolJsonSchema(ReadSessionContextOutputSchema);
