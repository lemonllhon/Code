import { z } from "zod";
import { timestampSchema } from "./core.js";

export const sessionActivityPhaseSchema = z.enum(["preparing", "waitingForModel", "compacting"]);
export type SessionActivityPhase = z.infer<typeof sessionActivityPhaseSchema>;

export const sessionActivitySummarySchema = z.object({
  phase: sessionActivityPhaseSchema,
  startedAt: timestampSchema,
  inputTokens: z.number().int().nonnegative().optional(),
});
export type SessionActivitySummary = z.infer<typeof sessionActivitySummarySchema>;
