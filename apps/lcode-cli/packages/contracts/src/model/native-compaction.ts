import { z } from "zod";
import type { ModelUsage } from "./usage.js";
import type { ModelRequest } from "./model.js";

export const nativeCompactionWindowSchema = z
  .object({
    protocol: z.enum(["openai-responses", "anthropic-messages"]),
    version: z.literal(1),
    privacyScope: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    scopeKey: z.string().regex(/^[a-f0-9]{64}$/u),
    modelId: z.string().min(1),
    payload: z.string().min(2).max(8_000_000),
    requestShapeHash: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict()
  .readonly();
export type NativeCompactionWindow = z.infer<typeof nativeCompactionWindowSchema>;
export type NativeCompactionCapability = {
  status: "supported" | "unsupported" | "unknown";
  protocol?: NativeCompactionWindow["protocol"];
  scopeKey?: string;
  modelId?: string;
  reason: string;
};
export type NativeCompactionResult =
  | { status: "compacted"; window: NativeCompactionWindow; usage: ModelUsage; summary?: string }
  | { status: "incomplete"; usage: ModelUsage };
export type NativeCompactionRequest = ModelRequest;
