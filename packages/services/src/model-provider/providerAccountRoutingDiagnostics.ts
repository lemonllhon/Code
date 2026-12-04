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
  const coolingCount = raw.recovery.filter(
    (item) => item.phase === "cooling" || item.phase === "half-open",
  ).length;
  return providerRoutingStatusSummarySchema.parse({
    requestedStrategy: last?.requestedStrategy ?? configuredStrategy,
    effectiveStrategy: last?.effectiveStrategy ?? configuredStrategy,
    ...(last?.fallbackReason ? { fallbackReason: last.fallbackReason } : {}),
    activeReservations: raw.owner.reservations,
    coolingCount,
    blockedCount: raw.blockedCount,
    ...(last?.outcome ? { lastOutcome: last.outcome } : {}),
    ...(last?.phase ? { lastPhase: last.phase } : {}),
    asOf: Math.max(0, Math.floor(raw.asOf)),
  });
}
