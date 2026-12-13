import type {
  ProviderApiKey,
  ProviderRoutingPolicy,
  RoutingFinish,
  RoutingWindow,
} from "@lcode/provider";
/** 新规则只接受策略；旧批量权重和优先级不再改变执行，额度身份由原快照另行管理。 */
export function apiKeyRoutingPolicy(
  policy: ProviderRoutingPolicy,
  _keys: readonly ProviderApiKey[],
): ProviderRoutingPolicy {
  return policy;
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
