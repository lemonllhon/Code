import {
  providerRoutingStatusSummarySchema,
  type ProviderRoutingPolicy,
  type ProviderRoutingStatusSummary,
  type RoutingStrategy,
} from "@lcode/shared";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import type { ProviderAccountScheduler } from "./providerAccountScheduler.js";

type RawSchedulerDiagnostics = ReturnType<ProviderAccountScheduler["readDiagnostics"]>;

export async function readOAuthRoutingDiagnosticsSummary(
  routing: Pick<ProviderAccountScheduler, "readDiagnostics">,
  readPolicy:
    | ((channelId: string) => Promise<ProviderRoutingPolicy | null | undefined>)
    | undefined,
  channelId: string,
): Promise<ProviderRoutingStatusSummary> {
  const channel = normalizeProviderAuthChannelId(channelId);
  const policy = await readPolicy?.(channel);
  return projectOAuthRoutingDiagnostics(
    policy?.strategy ?? "reliable-first",
    routing.readDiagnostics(channel),
  );
}

/** 将调度器内部诊断投影为不含账号 ID、句柄或私密信息的只读摘要 DTO。 */
export function projectOAuthRoutingDiagnostics(
  configuredStrategy: RoutingStrategy,
  raw: RawSchedulerDiagnostics,
  now = Date.now(),
): ProviderRoutingStatusSummary {
  if (!raw) {
    return providerRoutingStatusSummarySchema.parse({
      requestedStrategy: configuredStrategy,
      effectiveStrategy: configuredStrategy,
      activeReservations: 0,
      coolingCount: 0,
      blockedCount: 0,
      asOf: Math.max(0, Math.floor(now)),
    });
  }
  const last = raw.owner.lastDecision;
  // 修复：RoutingRecovery.inspect 的非健康态是 cooling / probing / probe-eligible / uncertain，
  // 此前误过滤不存在的 "half-open" 导致 probing/uncertain 漏计。
  const coolingCount = raw.recovery.filter((item) => item.phase !== "healthy").length;
  // 修复：策略在设置页切换后未发新请求前，requestedStrategy 必须立即反映当前配置，
  // 且仅当最近一次决策与当前配置策略一致时沿用其 effectiveStrategy 与 fallbackReason。
  const lastMatchesConfigured = last?.requestedStrategy === configuredStrategy;
  return providerRoutingStatusSummarySchema.parse({
    requestedStrategy: configuredStrategy,
    effectiveStrategy: lastMatchesConfigured
      ? (last?.effectiveStrategy ?? configuredStrategy)
      : configuredStrategy,
    ...(lastMatchesConfigured && last?.fallbackReason
      ? { fallbackReason: last.fallbackReason }
      : {}),
    activeReservations: raw.owner.reservations,
    coolingCount,
    blockedCount: raw.blockedCount,
    ...(last?.outcome ? { lastOutcome: last.outcome } : {}),
    ...(last?.phase ? { lastPhase: last.phase } : {}),
    asOf: Math.max(0, Math.floor(raw.asOf)),
  });
}
