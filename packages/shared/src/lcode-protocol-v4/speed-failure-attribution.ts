import { z } from "zod";

/** 高速档位被拒或中断终态失败时的只读归因事实；仅提示用户手动切换，不触发自动降档。 */
export const speedFailureAttributionSchema = z.strictObject({
  requestedSpeed: z.enum(["fast", "priority", "performance", "ultrafast"]),
  suggestedSpeed: z.enum(["default", "standard", "on_demand"]),
  cause: z.enum(["rejected", "interrupted"]),
});
export type SpeedFailureAttribution = z.infer<typeof speedFailureAttributionSchema>;
