import { createHash } from "node:crypto";
import type {
  ProviderApiKey,
  ProviderRoutingPolicy,
  RoutingFinish,
  RoutingRequest,
  RoutingWindow,
  SharedQuotaInput,
} from "@lcode/provider";
/** 新规则只接受策略；旧批量权重和优先级不再改变执行，额度身份由原快照另行管理。 */
export function apiKeyRoutingPolicy(
  policy: ProviderRoutingPolicy,
  _keys: readonly ProviderApiKey[],
): ProviderRoutingPolicy {
  return policy;
}

export function apiKeyPoolId(key: ProviderApiKey): string {
  return key.routing?.quotaPoolId ?? "key:" + createHash("sha256").update(key.id).digest("hex");
}

/** 私有额度由调度器校验，文件 owner 只能将 windows 作为共享约束。 */
export function buildApiKeySharedQuotaInput(
  key: ProviderApiKey,
  context: RoutingRequest,
  createdAt: number,
  candidateWindows: readonly RoutingWindow[],
  windows: readonly RoutingWindow[],
  policy?: ProviderRoutingPolicy | null,
): Omit<SharedQuotaInput, "providerId"> {
  const poolId = key.routing?.quotaPoolId;
  const { attemptId, scopeKey, modelKey, tokens, demands } = context;
  return {
    explicitPool: Boolean(poolId),
    poolId: apiKeyPoolId(key),
    reserveRules: policy?.reserveRules?.filter(
      (rule) =>
        !candidateWindows.some((window) => !window.shared && window.resourceId === rule.resourceId),
    ),
    keyId: key.id,
    request: { createdAt, attemptId, scopeKey, modelKey, tokens, demands },
    windows,
  };
}

export function buildApiKeyActualDemands(
  windows: readonly RoutingWindow[],
  result: RoutingFinish,
): Record<string, number> {
  const actualDemands: Record<string, number> = { ...result.actualDemands };
  const usage = result.tokens;
  const total =
    usage?.total ??
    (usage?.input !== undefined && usage.output !== undefined
      ? usage.input + usage.output
      : undefined);
  for (const window of windows) {
    if (actualDemands[window.resourceId] !== undefined) continue;
    // 修复：按次限流/额度窗口在真实请求结束时补记 requests=1，确保对账与历史速率生效。
    const amount =
      window.unit === "requests"
        ? result.outcome === "cancelled"
          ? undefined
          : 1
        : window.unit === "tokens"
          ? total
          : window.unit === "input_tokens"
            ? usage?.input
            : window.unit === "output_tokens"
              ? usage?.output
              : undefined;
    if (amount !== undefined) actualDemands[window.resourceId] = amount;
  }
  return actualDemands;
}
