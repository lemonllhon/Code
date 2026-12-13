import {
  routingFailureCodeSchema,
  type RoutingCandidate,
  type RoutingFailureCode,
  type RoutingPlan,
  type RoutingRequest,
} from "@lcode/shared/provider-routing";
import type { RoutingLedger } from "./ledger.js";
import type { RoutingBinding } from "./planner.js";
import { routingDemand } from "./values.js";

const FAILURE_PRIORITY: readonly RoutingFailureCode[] = [
  "route-cooling",
  "concurrency-full",
  "quota-exhausted",
  "reserve-unverifiable",
];

function candidateQuotaResetAt(
  candidate: RoutingCandidate,
  request: RoutingRequest,
  ledger: RoutingLedger,
  now: number,
): number | undefined {
  let latestResetAt = 0;
  let foundExhausted = false;
  for (const original of candidate.windows) {
    const window = ledger.reading(original);
    if (window.kind === "informational") continue;
    // 已到永久截止时间 expiresAt 的余额不会随周期重置恢复。
    if (window.expiresAt !== undefined && window.expiresAt <= now) return undefined;
    const fresh =
      window.quality === "fresh" && !(window.resetAt !== undefined && window.resetAt <= now);
    if (!fresh) continue;
    const left = ledger.available(window);
    const demand = routingDemand(request.demands, window.resourceId, window.unit, request.tokens);
    const exhausted =
      left === 0 ||
      (window.usedPercent !== undefined && window.usedPercent >= 100) ||
      (demand !== undefined && left !== undefined && demand > left);
    if (!exhausted) continue;
    foundExhausted = true;
    if (window.resetAt === undefined || !Number.isFinite(window.resetAt) || window.resetAt <= now)
      return undefined;
    latestResetAt = Math.max(latestResetAt, window.resetAt);
  }
  return foundExhausted && latestResetAt > now ? latestResetAt : undefined;
}

/**
 * 聚合全部候选不可用时的最终路由失败码与最早可恢复时间。
 *
 * 原因：多候选是“任一可用即可承接”的或关系；旧实现直接取 Object.values(plan.excluded)[0]，
 * 当排在前面的候选是 quota-exhausted / key-disabled 而后续候选仅短暂 route-cooling 时，
 * 会按列表顺序误报不可重试错误，阻断正常等待恢复。
 */
export function resolveRoutingRejection(input: {
  candidates: readonly RoutingCandidate[];
  request: RoutingRequest;
  plan: RoutingPlan;
  binding?: RoutingBinding;
  ledger: RoutingLedger;
  now: number;
}): { code: RoutingFailureCode; retryAt?: number } {
  const { candidates, request, plan, binding, ledger, now } = input;
  const hardBound = Boolean(
    binding &&
    (binding.portability === "provider-session-bound" ||
      (request.turnId !== undefined &&
        binding.turnId === request.turnId &&
        binding.portability !== "portable")),
  );
  const relevant = hardBound
    ? candidates.filter(
        (candidate) =>
          candidate.id === binding!.routeId && candidate.generation === binding!.generation,
      )
    : candidates;
  const planned = routingFailureCodeSchema.safeParse(plan.reason);
  let code: RoutingFailureCode;
  if (planned.success) {
    code = planned.data;
  } else {
    const reasons = relevant
      .map((candidate) => plan.excluded[candidate.id])
      .filter((value): value is string => value !== undefined);
    const prioritized = FAILURE_PRIORITY.find((target) => reasons.includes(target));
    if (prioritized) {
      code = prioritized;
    } else {
      const firstValid = reasons
        .map((reason) => routingFailureCodeSchema.safeParse(reason))
        .find((parsed) => parsed.success);
      code = firstValid?.data ?? "no-compatible-route";
    }
  }

  let retryAt = Infinity;
  if (code === "route-cooling") {
    for (const candidate of relevant) {
      if (plan.excluded[candidate.id] !== "route-cooling") continue;
      const at = candidate.availableAt;
      if (at !== undefined && Number.isFinite(at) && at > now) retryAt = Math.min(retryAt, at);
    }
  } else if (code === "quota-exhausted") {
    for (const candidate of relevant) {
      if (plan.excluded[candidate.id] !== "quota-exhausted") continue;
      const at = candidateQuotaResetAt(candidate, request, ledger, now);
      if (at !== undefined && at > now) retryAt = Math.min(retryAt, at);
    }
  }

  return {
    code,
    ...(Number.isFinite(retryAt) ? { retryAt } : {}),
  };
}
