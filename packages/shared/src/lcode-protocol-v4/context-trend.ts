import { z } from "zod";
import {
  contextPolicyObservationSchema,
  executionPolicyObservationSchema,
} from "../domains/providers/provider-execution-policy.js";

export const CONTEXT_TREND_SAMPLE_LIMIT = 200;
export const contextTrendSampleSchema = z
  .object({
    id: z.string().min(1),
    timestamp: z.number().finite().nonnegative(),
    kind: z.enum(["request", "compact"]),
    compressionMethod: z.enum(["summary", "native", "tool-results"]).optional(),
    tokenSource: z.enum(["provider_usage", "estimate"]).optional(),
    usedTokens: z.number().finite().nonnegative(),
    maxTokens: z.number().finite().positive().nullable(),
    modelId: z.string().optional(),
    providerId: z.string().optional(),
    turnId: z.string().optional(),
    tokensBefore: z.number().finite().nonnegative().optional(),
    contextPolicy: contextPolicyObservationSchema.optional(),
    privacy: executionPolicyObservationSchema.optional(),
  })
  .strict();
export type ContextTrendSample = z.infer<typeof contextTrendSampleSchema>;
export const contextTrendSchema = z
  .object({
    samples: z.array(contextTrendSampleSchema).max(CONTEXT_TREND_SAMPLE_LIMIT),
    truncated: z.boolean(),
  })
  .strict();
export type ContextTrend = z.infer<typeof contextTrendSchema>;

/** 持久化与实时事实共用稳定 ID；只保留最近样本，未知历史容量始终保留 null。 */
export function mergeContextTrend(
  current: ContextTrend | undefined,
  incoming: readonly ContextTrendSample[],
  truncated = false,
): ContextTrend {
  const byId = new Map((current?.samples ?? []).map((sample) => [sample.id, sample]));
  for (const sample of incoming) byId.set(sample.id, sample);
  const samples = [...byId.values()].sort(
    (a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id),
  );
  return {
    samples: samples.slice(-CONTEXT_TREND_SAMPLE_LIMIT),
    truncated: Boolean(
      current?.truncated || truncated || samples.length > CONTEXT_TREND_SAMPLE_LIMIT,
    ),
  };
}
