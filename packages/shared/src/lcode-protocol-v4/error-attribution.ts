import { z } from "zod";
import { reasoningFailureAttributionSchema } from "./reasoning-failure-attribution.js";
import { speedFailureAttributionSchema } from "./speed-failure-attribution.js";
import { routingFailureInfoSchema } from "../domains/providers/provider-routing.js";

export const errorAttributionSchema = z
  .object({
    source: z.enum(["provider", "runtime", "tool", "network"]).optional(),
    reason: z.string().min(1).max(160).optional(),
    errorPhase: z
      .enum([
        "prepare",
        "configuration",
        "connect",
        "response",
        "stream",
        "parse",
        "validation",
        "unhandled",
      ])
      .optional(),
    exceptionKind: z
      .enum([
        "api_call",
        "generic",
        "protocol",
        "provider_business",
        "transport",
        "type_error",
        "validation",
      ])
      .optional(),
    providerId: z.string().min(1).max(160).optional(),
    modelId: z.string().min(1).max(160).optional(),
    providerKind: z.string().min(1).max(160).optional(),
    transport: z.enum(["http", "sse", "websocket"]).optional(),
    statusCode: z.number().int().min(100).max(599).optional(),
    providerErrorCode: z.string().min(1).max(160).optional(),
    retryable: z.boolean().optional(),
    routing: routingFailureInfoSchema.optional(),
    speedFailure: speedFailureAttributionSchema.optional(),
    reasoningFailure: reasoningFailureAttributionSchema.optional(),
    retryDisposition: z.enum(["retryable", "exhausted", "terminal"]).optional(),
    retryBudgetExhausted: z.boolean().optional(),
  })
  .strict();
export type ErrorAttribution = z.infer<typeof errorAttributionSchema>;
