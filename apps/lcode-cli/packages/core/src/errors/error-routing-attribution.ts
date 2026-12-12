import type { ErrorAttribution, SpeedFailureAttribution } from "@lcode/contracts";
import { reasoningFailureAttributionSchema } from "@lcode/shared/lcode-protocol-v4";
import { routingFailureInfoSchema } from "@lcode/shared/provider-routing";

const FAST_SPEED_VALUES = new Set<SpeedFailureAttribution["requestedSpeed"]>([
  "fast",
  "priority",
  "performance",
  "ultrafast",
]);
const SUGGESTED_SPEED_VALUES = new Set<SpeedFailureAttribution["suggestedSpeed"]>([
  "default",
  "standard",
  "on_demand",
]);

function parseSpeedFailureAttribution(value: unknown): SpeedFailureAttribution | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 3) return undefined;
  const { requestedSpeed, suggestedSpeed, cause } = record;
  if (
    typeof requestedSpeed !== "string" ||
    !FAST_SPEED_VALUES.has(requestedSpeed as SpeedFailureAttribution["requestedSpeed"]) ||
    typeof suggestedSpeed !== "string" ||
    !SUGGESTED_SPEED_VALUES.has(suggestedSpeed as SpeedFailureAttribution["suggestedSpeed"]) ||
    (cause !== "rejected" && cause !== "interrupted")
  )
    return undefined;
  return {
    requestedSpeed: requestedSpeed as SpeedFailureAttribution["requestedSpeed"],
    suggestedSpeed: suggestedSpeed as SpeedFailureAttribution["suggestedSpeed"],
    cause,
  };
}

/** 原 adapter 已知的安全事实随错误投影传递，不能让 UI 从英文文案反推恢复状态。 */
export function projectRoutingAttribution(
  contexts: readonly Record<string, unknown>[],
): Pick<
  ErrorAttribution,
  "routing" | "speedFailure" | "reasoningFailure" | "retryDisposition" | "retryBudgetExhausted"
> {
  const result: Pick<
    ErrorAttribution,
    "routing" | "speedFailure" | "reasoningFailure" | "retryDisposition" | "retryBudgetExhausted"
  > = {};
  for (const context of contexts) {
    const routing = routingFailureInfoSchema.safeParse(context.routing);
    if (!result.routing && routing.success) result.routing = routing.data;
    if (!result.reasoningFailure && context.reasoningFailure) {
      const fact = reasoningFailureAttributionSchema.safeParse(context.reasoningFailure);
      if (fact.success) result.reasoningFailure = fact.data;
    }
    if (!result.speedFailure) {
      const speedFailure = parseSpeedFailureAttribution(context.speedFailure);
      if (speedFailure) result.speedFailure = speedFailure;
    }
    const disposition = context.retryDisposition;
    if (
      !result.retryDisposition &&
      (disposition === "retryable" || disposition === "exhausted" || disposition === "terminal")
    )
      result.retryDisposition = disposition;
    if (
      result.retryBudgetExhausted === undefined &&
      typeof context.retryBudgetExhausted === "boolean"
    )
      result.retryBudgetExhausted = context.retryBudgetExhausted;
  }
  return result;
}
