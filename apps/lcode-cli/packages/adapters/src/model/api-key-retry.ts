import type { ModelRetryBudget } from "@lcode/contracts";
import { PROVIDER_ROUTING_FAILOVER_HEADER } from "@lcode/shared";
import type { ApiKeyBoundAttempt } from "./model-execution.js";
import { retryBudgetAllows } from "./retry-budget.js";
import { RuntimeHeadersRefreshError } from "./runner-runtime-headers.js";

/** 401/403、402/明确余额耗尽或明确 Key/局部池 429 才能切换；每次必须重新经过 Runner 的预算和准入。 */
export function canRotateApiKey(input: {
  apiKeyAttempt?: ApiKeyBoundAttempt;
  error: unknown;
  signal?: AbortSignal;
  outputCommitted?: boolean;
  retryBudget?: ModelRetryBudget;
  attempt: number;
  maxAttempts: number;
}): boolean {
  return Boolean(
    input.apiKeyAttempt?.canRotate &&
    !input.signal?.aborted &&
    !input.outputCommitted &&
    !(input.error instanceof RuntimeHeadersRefreshError) &&
    retryBudgetAllows(input.retryBudget, input.attempt, input.maxAttempts),
  );
}

/** 仅信任本机 OAuth Host 经过替代账号验真后签发的切换头，在原预算与未提交输出边界内立即切换。 */
export function canFailoverOAuthAccount(input: {
  responseHeaders?: Record<string, string>;
  error: unknown;
  signal?: AbortSignal;
  outputCommitted?: boolean;
  retryBudget?: ModelRetryBudget;
  attempt: number;
  maxAttempts: number;
}): boolean {
  if (
    !input.responseHeaders ||
    input.signal?.aborted ||
    input.outputCommitted ||
    input.error instanceof RuntimeHeadersRefreshError ||
    !retryBudgetAllows(input.retryBudget, input.attempt, input.maxAttempts)
  ) {
    return false;
  }
  return (
    new Headers(input.responseHeaders)
      .get(PROVIDER_ROUTING_FAILOVER_HEADER)
      ?.trim()
      .toLowerCase() === "account"
  );
}
