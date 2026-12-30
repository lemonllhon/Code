import { z } from "zod";
import { timestampSchema } from "./core.js";

export const cuaTakeoverPhaseSchema = z.enum(["stopping", "released", "unknown"]);
export type CuaTakeoverPhase = z.infer<typeof cuaTakeoverPhaseSchema>;

export const cuaTakeoverSourceSchema = z.enum([
  "main-ui",
  "desktop-assistant",
  "local-guide",
  "assistant-disconnect",
]);
export type CuaTakeoverSource = z.infer<typeof cuaTakeoverSourceSchema>;

/**
 * Host 广播的多入口 CUA 接管回执投影；仅限本地 desktop-continuous 连接消费。
 * 不持久化、不进入 web-remote-replayable 恢复队列，按 (workspaceKey, sessionId, turnId) + seq 去重。
 */
export const cuaTakeoverStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    workspaceKey: z.string().trim().min(1).max(2_048),
    sessionId: z.string().trim().min(1).max(256),
    turnId: z.string().trim().min(1).max(256),
    toolCallId: z.string().trim().min(1).max(256).optional(),
    state: cuaTakeoverPhaseSchema,
    source: cuaTakeoverSourceSchema,
    seq: z.number().int().positive(),
    reasonCode: z.string().trim().min(1).max(256).optional(),
    occurredAt: timestampSchema,
  })
  .strict();
export type CuaTakeoverState = z.infer<typeof cuaTakeoverStateSchema>;
