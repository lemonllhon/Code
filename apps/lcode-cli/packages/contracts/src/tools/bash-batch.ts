// ============================================================
// BashBatch Tool - Parallel & DAG Shell Batch Execution
// ============================================================

import { z } from "zod";
import type { ToolCallId, TraceId } from "../interfaces/shared.js";
import { semanticBoolean, semanticNumber } from "./bash.js";
import { toToolJsonSchema } from "./json-schema.js";

export const BASH_BATCH_TOOL_NAME = "BashBatch" as const;
export const BASH_BATCH_DEFAULT_BUDGET_BYTES = 10_240;
export const BASH_BATCH_MAX_BUDGET_BYTES = 60_000;
export const BASH_BATCH_MAX_JOBS = 32;
export const BASH_BATCH_MAX_TIMEOUT_MS = 600_000;

export const BashBatchJobSpecSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .describe("Unique job identifier within this batch (alphanumeric/underscore recommended)"),
    cmd: z.string().min(1).describe("Shell command to execute for this job"),
    cwd: z
      .string()
      .optional()
      .describe("Optional working directory for this job (relative to batch cwd or workspace)"),
    after: z
      .array(z.string().min(1))
      .optional()
      .describe(
        "Optional list of upstream job IDs that must succeed first. Exposes $OUT_<id> and $FILE_<id>.",
      ),
    timeout: semanticNumber(z.number().int().positive().max(BASH_BATCH_MAX_TIMEOUT_MS))
      .optional()
      .describe(`Optional per-job timeout in milliseconds (max ${BASH_BATCH_MAX_TIMEOUT_MS})`),
  })
  .strict();

export type BashBatchJobSpec = z.infer<typeof BashBatchJobSpecSchema>;

export const BashBatchInputSchema = z
  .object({
    cmds: z
      .array(z.string().min(1))
      .max(BASH_BATCH_MAX_JOBS)
      .optional()
      .describe("Shorthand list of independent commands to run concurrently in one turn"),
    jobs: z
      .array(BashBatchJobSpecSchema)
      .max(BASH_BATCH_MAX_JOBS)
      .optional()
      .describe(
        "Explicit DAG of jobs with optional `after` dependencies and `$OUT_<id>` / `$FILE_<id>` forwarding",
      ),
    cwd: z
      .string()
      .optional()
      .describe("Optional default working directory for all commands in this batch"),
    timeout: semanticNumber(z.number().int().positive().max(BASH_BATCH_MAX_TIMEOUT_MS))
      .optional()
      .describe(
        `Optional default timeout in milliseconds applied to each command/job in this batch (max ${BASH_BATCH_MAX_TIMEOUT_MS})`,
      ),
    max_output_bytes: semanticNumber(
      z.number().int().min(1_024).max(BASH_BATCH_MAX_BUDGET_BYTES),
    )
      .optional()
      .describe(
        `Shared inline output budget across all jobs in bytes (default ${BASH_BATCH_DEFAULT_BUDGET_BYTES})`,
      ),
    fail_fast: semanticBoolean()
      .optional()
      .describe("Stop launching subsequent DAG waves after the first job failure"),
    description: z
      .string()
      .optional()
      .describe("Brief active-voice summary of what this command batch inspects or executes"),
  })
  .strict();

export type BashBatchInput = z.infer<typeof BashBatchInputSchema>;

export const BashBatchInputJsonSchema = toToolJsonSchema(BashBatchInputSchema);

export const BashBatchJobStatusSchema = z.enum([
  "completed",
  "failed",
  "timed_out",
  "cancelled",
  "spawn_error",
  "skipped",
]);

export type BashBatchJobStatus = z.infer<typeof BashBatchJobStatusSchema>;

export const BashBatchJobOutputSchema = z
  .object({
    id: z.string(),
    command: z.string(),
    status: BashBatchJobStatusSchema,
    exitCode: z.number().int().optional(),
    durationMs: z.number().nonnegative(),
    stdout: z.string(),
    stderr: z.string(),
    truncated: z.boolean(),
    rawOutputPath: z.string().optional(),
  })
  .strict();

export type BashBatchJobOutput = z.infer<typeof BashBatchJobOutputSchema>;

export const BashBatchOutputSchema = z
  .object({
    status: z.enum(["completed", "partial_failure", "failed", "cancelled"]),
    totalJobs: z.number().int().nonnegative(),
    succeededJobs: z.number().int().nonnegative(),
    failedJobs: z.number().int().nonnegative(),
    skippedJobs: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
    totalOutputBytes: z.number().int().nonnegative(),
    budgetBytes: z.number().int().positive(),
    truncated: z.boolean(),
    jobs: z.array(BashBatchJobOutputSchema),
  })
  .strict();

export type BashBatchOutput = z.infer<typeof BashBatchOutputSchema>;

export const BashBatchOutputJsonSchema = toToolJsonSchema(BashBatchOutputSchema);

export interface BashBatchToolCall {
  id: ToolCallId;
  name: typeof BASH_BATCH_TOOL_NAME;
  input: BashBatchInput;
  traceId: TraceId;
  startedAt: Date;
}

export interface BashBatchToolResult {
  toolCallId: ToolCallId;
  output: BashBatchOutput;
  traceId: TraceId;
  durationMs: number;
}
