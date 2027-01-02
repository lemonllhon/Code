import {
  readRateLimitHint,
  readRateLimitScope,
  type RoutingCandidate,
  type RoutingRecovery,
  type RoutingRecoveryPermit,
  type RoutingRequest,
  type RoutingScheduler,
  type HttpCooldownFeedback,
} from "@lcode/provider";
import { PROVIDER_ROUTING_FAILOVER_HEADER } from "@lcode/shared";
import type { ProviderAccountQuotas } from "./providerAccountQuotas.js";
import { codexCreditResponse, observeZcodePlanRefusal } from "./providerAccountCreditRecovery.js";

type Cached = ReturnType<ProviderAccountQuotas["peek"]>;
const MAX_REST = 35 * 86400000;
const CODEX_DEFAULT_REST = 5 * 3600000;
/** 非 Codex OAuth 渠道明确额度/余额耗尽且未返回重置时间时的默认冷却（5 分钟）。 */
export const ACCOUNT_QUOTA_EXHAUSTION_COOLDOWN_MS = 5 * 60_000;
const CREDIT_MARKER = "x-lcode-credit-exhausted";
const ACCOUNT_QUOTA_EXHAUSTION_CODES = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "exceeded_current_quota_error",
  "1113",
  "1308",
  "1310",
  "2056",
  "1008",
  "20097",
  "6004",
]);

function normalizeCode(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseTimestamp(value: unknown, now: number): number | undefined {
  let result: number;
  if (typeof value === "number" && Number.isFinite(value))
    result = value < 1e12 ? value * 1000 : value;
  else if (typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/u.test(value))
    result = Date.parse(value);
  else return undefined;
  return Number.isFinite(result) && result > now ? Math.min(now + MAX_REST, result) : undefined;
}

async function readQuotaBodyFacts(
  response: Response,
  now: number,
): Promise<{ resetAt?: number; quotaExhaustedCode: boolean }> {
  const reader = response.clone().body?.getReader();
  if (!reader) return { quotaExhaustedCode: false };
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 65536) return { quotaExhaustedCode: false };
      chunks.push(part.value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    let resetAt: number | undefined;
    for (const item of [value?.error, value])
      for (const field of ["resets_at", "reset_at"])
        if (!resetAt && parseTimestamp(item?.[field], now))
          resetAt = parseTimestamp(item[field], now);
    const quotaExhaustedCode = [
      value?.error?.code,
      value?.error?.type,
      value?.error?.error_code,
      value?.code,
      value?.error_code,
      value?.base_resp?.status_code,
    ].some((candidate) => {
      const code = normalizeCode(candidate);
      // 真实 OAuth 账号提供重置时间时可确认归属。只返回 usage_limit_reached 的网关仍走渠道探测。
      return (
        code !== undefined &&
        (ACCOUNT_QUOTA_EXHAUSTION_CODES.has(code) ||
          (code === "usage_limit_reached" && resetAt !== undefined))
      );
    });
    return { resetAt, quotaExhaustedCode };
  } catch {
    /* 非 JSON/截断错误体不提供额度事实，保留原始响应。 */
    return { quotaExhaustedCode: false };
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/**
 * 统一归一化 OAuth 账号级额度/余额耗尽响应：
 * - 剥离任何上游伪造的内部路由头；
 * - Codex 402 维持原标注；非 Codex 402 标注 key 作用域与有界冷却；
 * - 无 scope 的 429 仅在明确命中账号额度耗尽业务码时标为 key 作用域，通用限流仍保持供应商级保护。
 */
export async function normalizeAccountQuotaResponse(
  response: Response,
  channel: string,
  cached: Cached,
  now: number,
): Promise<Response> {
  // 402 可能明确属于单个请求、模型或共享池。只有账号级余额拒绝才能补写 key 标记。
  const scope = readRateLimitScope(response.headers);
  const accountCredit = response.status === 402 && (!scope || scope === "key");
  if (channel === "codex" && accountCredit) {
    const normalized = await codexCreditResponse(response, channel, cached, now);
    if (!normalized.headers.has(PROVIDER_ROUTING_FAILOVER_HEADER)) return normalized;
    const headers = new Headers(normalized.headers);
    headers.delete(PROVIDER_ROUTING_FAILOVER_HEADER);
    return new Response(normalized.body, {
      status: normalized.status,
      statusText: normalized.statusText,
      headers,
    });
  }
  const hasUntrustedMarkers =
    response.headers.has(CREDIT_MARKER) || response.headers.has(PROVIDER_ROUTING_FAILOVER_HEADER);
  if (accountCredit) {
    const headers = new Headers(response.headers);
    headers.delete(CREDIT_MARKER);
    headers.delete(PROVIDER_ROUTING_FAILOVER_HEADER);
    const { resetAt: bodyReset } = await readQuotaBodyFacts(response, now);
    const headerReset = parseTimestamp(Number(headers.get("x-lcode-quota-reset-at")), now);
    const explicitRetry = ["retry-after", "retry-after-ms"].some((name) => headers.has(name))
      ? readRateLimitHint(headers, now).delayMs
      : undefined;
    const reset =
      bodyReset ?? headerReset ?? now + (explicitRetry ?? ACCOUNT_QUOTA_EXHAUSTION_COOLDOWN_MS);
    headers.set("x-lcode-rate-limit-scope", "key");
    headers.set("x-lcode-quota-reset-at", String(Math.ceil(Math.min(now + MAX_REST, reset))));
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  if (response.status === 429 && !readRateLimitScope(response.headers)) {
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (!contentType || contentType.includes("json") || contentType.includes("text/plain")) {
      const { quotaExhaustedCode, resetAt } = await readQuotaBodyFacts(response, now);
      if (quotaExhaustedCode) {
        const headers = new Headers(response.headers);
        headers.delete(CREDIT_MARKER);
        headers.delete(PROVIDER_ROUTING_FAILOVER_HEADER);
        headers.set("x-lcode-rate-limit-scope", "key");
        if (resetAt !== undefined)
          headers.set("x-lcode-quota-reset-at", String(Math.ceil(resetAt)));
        if (
          !headers.has("retry-after") &&
          !headers.has("retry-after-ms") &&
          !headers.has("x-lcode-quota-reset-at")
        )
          headers.set(
            "retry-after",
            String(Math.ceil(ACCOUNT_QUOTA_EXHAUSTION_COOLDOWN_MS / 1000)),
          );
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
    }
  }
  if (!hasUntrustedMarkers) return response;
  const headers = new Headers(response.headers);
  headers.delete(CREDIT_MARKER);
  headers.delete(PROVIDER_ROUTING_FAILOVER_HEADER);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function resolveCreditFailureDelayMs(
  channel: string,
  response: Response | undefined,
  now: number,
): number {
  const defaultDelay =
    channel === "codex" ? CODEX_DEFAULT_REST : ACCOUNT_QUOTA_EXHAUSTION_COOLDOWN_MS;
  if (!response) return defaultDelay;
  const hasExplicit =
    response.headers.has("x-lcode-quota-reset-at") ||
    response.headers.has("retry-after-ms") ||
    response.headers.has("retry-after");
  return hasExplicit ? readRateLimitHint(response.headers, now).delayMs : defaultDelay;
}

export type AccountBlockEntry = {
  channel: string;
  generation: number;
  credentialGeneration?: number;
  until: number;
};

export function isAccountRouteBlocked(
  blocked: ReadonlyMap<string, AccountBlockEntry>,
  account: { connectionId: string; generation: number; routingEpoch?: number },
  model: { protocol: string; id: string },
  at: number,
): boolean {
  // 鉴权故障随原凭据退休；两层阻断都检查，避免失效鉴权项遮住有效的模型冷却。
  return [
    blocked.get(account.connectionId),
    blocked.get(JSON.stringify([account.connectionId, model.protocol, model.id])),
  ].some(
    (block) =>
      block &&
      block.generation === (account.routingEpoch ?? 0) &&
      (block.credentialGeneration === undefined ||
        block.credentialGeneration === account.generation) &&
      block.until > at,
  );
}

export function recordAccountRejection(input: {
  channel: string;
  account: { connectionId: string; generation: number; routingEpoch?: number };
  model: { protocol: string; id: string };
  response: Response;
  recovery: RoutingRecovery;
  permit: RoutingRecoveryPermit;
  blocked: Map<
    string,
    { channel: string; generation: number; credentialGeneration?: number; until: number }
  >;
  resources: { account: string; provider: string; model: string; shared: string[] };
  affected: (scope: string | undefined, status: number) => string[];
  failHttp: (feedback: HttpCooldownFeedback) => void;
  now: number;
  flags?: { requestRejected?: boolean; modelRefused?: boolean };
}): void {
  const { channel, account, model, response, recovery, permit, blocked, resources, now, flags } =
    input;
  const scope = readRateLimitScope(response.headers);
  if ([401, 403].includes(response.status) && scope && scope !== "key") {
    // 明确的请求拒绝不能禁用凭据；其余范围只登记对应资源，避免波及同账号的其他模型。
    if (scope !== "request" && !flags?.requestRejected)
      recovery.fail(
        permit,
        input.affected(scope, response.status),
        now + readRateLimitHint(response.headers, now).delayMs,
      );
    return;
  }
  if (response.status === 402) {
    if (scope === "request" || (flags?.requestRejected && scope && scope !== "key")) return;
    input.failHttp({
      statusCode: 402,
      rateLimitScope: scope ?? "key",
      retryAfterMs: resolveCreditFailureDelayMs(channel, response, now),
    });
    return;
  }
  const zcodeHandled = observeZcodePlanRefusal(
    channel,
    response,
    recovery,
    permit,
    resources.account,
    now,
  );
  if (response.status === 401 || (response.status === 403 && !flags?.requestRejected)) {
    blocked.set(account.connectionId, {
      channel,
      generation: account.routingEpoch ?? 0,
      credentialGeneration: account.generation,
      until: Infinity,
    });
  }
  // Copilot 模型拒绝仅阻断当前账号上的该模型，允许同渠道另一健康账号接管。
  if (flags?.modelRefused) {
    blocked.set(JSON.stringify([account.connectionId, model.protocol, model.id]), {
      channel,
      generation: account.routingEpoch ?? 0,
      credentialGeneration: account.generation,
      until: Infinity,
    });
  }
  if (!zcodeHandled && (response.status === 429 || response.status >= 500)) {
    // hint.scope 缺省会回填 provider，不能因此把中转的未知范围 429 当作明确渠道限流。
    const hint = readRateLimitHint(response.headers, now);
    input.failHttp({
      statusCode: response.status,
      rateLimitScope: scope,
      retryAfterMs: hint.delayMs,
      quotaResetAt: hint.resetAt,
    });
  }
}

/** 5xx 和冲突不能证明未送达；即便驱动返回 400，已部分回传的工具或失联的远端回合也必须留在原账号。 */
export function isConfirmedAccountRejection(response: Response): boolean {
  const code = response.headers.get("x-lcode-driver-error-code");
  return (
    [400, 401, 402, 403, 429].includes(response.status) &&
    !code?.startsWith("tool_ack_unconfirmed_") &&
    code !== "thread_observation_lost"
  );
}

/** 仅当失败归属当前账号/模型/局部共享池，且路由规划确认存在其他可用且未被硬绑定排斥的账号时，才允许触发账号切换。 */
export function canFailoverOAuthRoute(input: {
  owner: RoutingScheduler;
  candidates: readonly RoutingCandidate[];
  selectedRouteId: string;
  request: RoutingRequest;
  response: Response;
  resources: { provider: string; shared: readonly string[] };
  flags?: { requestRejected?: boolean; modelRefused?: boolean };
  providerAvailable: boolean;
  canTransfer?: () => boolean;
  isUnavailable: (id: string) => boolean;
}): boolean {
  if (!input.providerAvailable || !isConfirmedAccountRejection(input.response)) return false;
  const { response, flags, resources } = input;
  const scope = readRateLimitScope(response.headers);
  // Cursor 的套餐拒绝也标记为非凭据错误，但驱动明确限定在当前账号的模型上。
  if (
    scope === "provider" ||
    scope === "request" ||
    (flags?.requestRejected && !flags.modelRefused)
  )
    return false;
  const hasDedicatedPool = resources.shared.some((key) => key !== resources.provider);
  const failoverable =
    response.status === 402 ||
    response.status === 401 ||
    (response.status === 403 && !flags?.requestRejected) ||
    Boolean(flags?.modelRefused) ||
    (response.status === 429 &&
      (response.headers.get("x-lcode-zcode-plan-refusal") === "1113" ||
        scope === "key" ||
        scope === "model" ||
        ((scope === "pool" || scope === "shared") && hasDedicatedPool)));
  if (!failoverable) return false;
  const refreshed: RoutingCandidate[] = input.candidates.map((candidate) =>
    candidate.id === input.selectedRouteId || input.isUnavailable(candidate.id)
      ? { ...candidate, unavailable: "route-cooling" }
      : candidate,
  );
  const next = {
    ...input.request,
    attemptId: `${input.request.attemptId}#failover`,
  };
  // 明确的单账号拒绝可以预览本次物理流释放后的候选，不在响应头阶段抢占或解除绑定。
  const portable = input.canTransfer?.() === true;
  if (portable) next.accountQuotaPolicy = "rebind-if-exhausted";
  const nextPlan = input.owner.plan(refreshed, next, { previewAccountRejection: portable });
  return nextPlan.routes.some((routeId) => routeId !== input.selectedRouteId);
}
