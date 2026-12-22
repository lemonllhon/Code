import { z } from "zod";
import { timestampSchema } from "./core.js";

export const sessionActivityPhaseSchema = z.enum(["preparing", "waitingForModel", "compacting"]);
export type SessionActivityPhase = z.infer<typeof sessionActivityPhaseSchema>;

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const positiveCount = count.positive().optional();
// 等待期间只转发可验证的统计量。未知和实测为零必须区分，避免把跳过的诊断显示为零错误。
export const modelWaitWorkSchema = z
  .object({
    changedFiles: positiveCount,
    additions: count.optional(),
    deletions: count.optional(),
    outlines: positiveCount,
    comparedEdits: positiveCount,
    newDiagnostics: count.optional(),
    memoryMatches: positiveCount,
    historyMatches: positiveCount,
  })
  .strict()
  .refine(
    (work) =>
      Object.values(work).some((value) => value !== undefined) &&
      (work.additions === undefined) === (work.deletions === undefined) &&
      (work.additions === undefined || work.changedFiles !== undefined) &&
      (work.comparedEdits === undefined) === (work.newDiagnostics === undefined),
  );
export type ModelWaitWork = z.infer<typeof modelWaitWorkSchema>;

export const sessionActivitySummarySchema = z
  .object({
    phase: sessionActivityPhaseSchema,
    startedAt: timestampSchema,
    inputTokens: z.number().int().nonnegative().optional(),
    waitWork: modelWaitWorkSchema.optional(),
    waitStage: z.enum(["streaming", "stalled"]).optional(),
  })
  .refine(
    (activity) =>
      activity.phase === "waitingForModel" || (!activity.waitWork && !activity.waitStage),
  );
export type SessionActivitySummary = z.infer<typeof sessionActivitySummarySchema>;
