import {
  PROVIDER_ACCOUNT_RELAY_CHUNK_BYTES,
  PROVIDER_ACCOUNT_RELAY_MAX_BODY_BYTES,
  PROVIDER_OAUTH_TICKET_EXPIRY_HEADER,
  PROVIDER_OAUTH_TICKET_EXPIRY_RELAY_CAPABILITY,
  PROVIDER_ROUTING_FAILOVER_HEADER,
  PROVIDER_ROUTING_FAILOVER_RELAY_CAPABILITY,
  providerAccountRelayOpenSchema,
  providerAccountRelayHeadSchema,
  providerAccountRelayRequestIdSchema,
  providerApiRelayTargetSchema,
  routingUsageSchema,
  type ProviderAccountRelayOpen,
} from "@lcode/shared";
import { readRateLimitScope } from "@lcode/provider";
import type { ProviderAccounts } from "./providerAccounts.js";
import type { ProviderAccountRelayService } from "./providerAccountRelay.js";
import type { DesktopApiKeyRelay } from "./desktopApiKeyRelay.js";
import { stripCrossHostRoutingClock } from "./providerAccountRelayRouting.js";

interface RelayRequest {
  controller: AbortController;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
  pending?: Uint8Array;
  reading: boolean;
}
const paths = {
  "anthropic-messages": "/messages",
  "openai-responses": "/responses",
  "openai-chat-completions": "/chat/completions",
};

/** 每条物理连接独立撤销；账号/续期仍由原 Local Host ProviderAccounts 持有。 */
export function createProviderAccountRelaySource(
  accounts: ProviderAccounts,
  apiKeyRelay?: DesktopApiKeyRelay,
): {
  service: ProviderAccountRelayService;
  dispose(): void;
} {
  const requests = new Map<string, RelayRequest>();
  const feedback = new Map<
    string,
    { expires: number; auth: { baseURL: string; apiKey: string } }
  >();
  let disposed = false;
  const cancel = async (id: string): Promise<void> => {
    providerAccountRelayRequestIdSchema.parse(id);
    const current = requests.get(id);
    if (!current) return;
    requests.delete(id);
    current.controller.abort();
    await current.reader?.cancel().catch(() => {});
  };
  const service: ProviderAccountRelayService = {
    getRoutingCapabilities: async () => [
      "single-attempt-routing-v1",
      PROVIDER_OAUTH_TICKET_EXPIRY_RELAY_CAPABILITY,
      PROVIDER_ROUTING_FAILOVER_RELAY_CAPABILITY,
      ...(apiKeyRelay ? ["desktop-api-egress-v1"] : []),
    ],
    async canRouteApiKey(input) {
      return (
        !disposed &&
        !!apiKeyRelay &&
        apiKeyRelay.canRoute(providerApiRelayTargetSchema.parse(input))
      );
    },
    async observeRoutingUsage(id, usage) {
      providerAccountRelayRequestIdSchema.parse(id);
      const current = feedback.get(id);
      if (disposed || !current || current.expires <= Date.now()) throw new Error("owner-stale");
      const value = routingUsageSchema.parse(usage);
      const response = await fetch(current.auth.baseURL + "/routing/usage", {
        method: "POST",
        headers: {
          authorization: `Bearer ${current.auth.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(value),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error("Routing usage feedback unavailable");
    },
    onDidChange: accounts.onDidChange,
    getView: () => accounts.getView(),
    checkinAccount: (id) => accounts.checkinAccount(id),
    checkinAll: (channel) => accounts.checkinAll(channel),
    setAutomaticCheckin: (id, enabled) => accounts.setAutomaticCheckin(id, enabled),
    startAuthorization: (input) => accounts.startAuthorization(input),
    getAuthorization: (id) => accounts.getAuthorization(id),
    completeAuthorization: (id, code) => accounts.completeAuthorization(id, code),
    cancelAuthorization: (id) => accounts.cancelAuthorization(id),
    refreshModels: (id) => accounts.refreshModels(id),
    getQuota: (id, force) => accounts.getQuota(id, force),
    getRoutingDiagnostics: (channel) => accounts.getRoutingDiagnostics(channel),
    removeAccount: (id) => accounts.removeAccount(id),
    removeChannelAccounts: (channel) => accounts.removeChannelAccounts(channel),
    setAccountEnabled: (id, enabled) => accounts.setAccountEnabled(id, enabled),
    async open(input) {
      let request: ProviderAccountRelayOpen;
      let body: Buffer;
      try {
        request = providerAccountRelayOpenSchema.parse(input);
        body = Buffer.from(request.body, "base64");
        if (
          body.length > PROVIDER_ACCOUNT_RELAY_MAX_BODY_BYTES ||
          JSON.parse(body.toString("utf8"))?.model !== request.modelId
        )
          throw new Error("invalid model");
      } catch {
        throw new Error("OAuth relay model request invalid");
      }
      if (disposed || requests.has(request.requestId))
        throw new Error("OAuth relay request unavailable");
      const current: RelayRequest = { controller: new AbortController(), reading: false };
      requests.set(request.requestId, current);
      try {
        const response = await dispatch(request, body, current.controller.signal);
        current.controller.signal.throwIfAborted();
        current.reader = response.body?.getReader();
        const headers: Record<string, string> = {};
        for (const key of [
          "content-type",
          "retry-after",
          "retry-after-ms",
          "x-lcode-rate-limit-scope",
          "x-lcode-credit-exhausted",
          "x-lcode-quota-reset-at",
          "x-zcode-connection-id",
          "x-zcode-routing-strategy",
          "x-zcode-routing-reason",
        ] as const) {
          // 本地允许大小写混用。直接按小写枚举过滤会让远端把明确的单账号限流当成整条渠道限流。
          const value =
            key === "x-lcode-rate-limit-scope"
              ? readRateLimitScope(response.headers)
              : response.headers.get(key);
          // 辅助事实逐字段校验；未知限流头不能让严格 DTO 拒绝原本成功的模型响应。
          const parsed = providerAccountRelayHeadSchema.shape.headers.shape[key].safeParse(
            value ?? undefined,
          );
          if (parsed.success && parsed.data !== undefined) headers[key] = parsed.data;
        }
        // 旧版远端严格校验 relay head，仅在对端声明支持时传回 Host 的未派发证明。
        if (
          request.oauthTicketExpiryProof &&
          !request.apiKeyRelay &&
          response.status === 409 &&
          headers["x-zcode-routing-reason"] === "attempt-expired" &&
          response.headers.get(PROVIDER_OAUTH_TICKET_EXPIRY_HEADER) === "1"
        )
          headers[PROVIDER_OAUTH_TICKET_EXPIRY_HEADER] = "1";
        // 兼容旧版远端严格校验：仅在对端声明支持且非 API Key relay 时转发 Host 验证的账号切换提示。
        if (
          request.routingFailoverHint &&
          !request.apiKeyRelay &&
          response.headers.get(PROVIDER_ROUTING_FAILOVER_HEADER) === "account"
        )
          headers[PROVIDER_ROUTING_FAILOVER_HEADER] = "account";
        return { status: response.status, headers };
      } catch {
        await cancel(request.requestId);
        // 任意 driver 错误可能带请求材料；私有 RPC 也只返回固定错误，不串出 token/body。
        throw new Error("OAuth relay model request failed");
      }
    },
    async read(id) {
      providerAccountRelayRequestIdSchema.parse(id);
      const current = requests.get(id);
      if (!current || current.reading) throw new Error("OAuth relay request unavailable");
      current.reading = true;
      try {
        current.controller.signal.throwIfAborted();
        let bytes = current.pending;
        if (!bytes) {
          const next = await current.reader?.read();
          current.controller.signal.throwIfAborted();
          if (!next || next.done) {
            requests.delete(id);
            current.reader?.releaseLock();
            return { done: true };
          }
          bytes = next.value;
        }
        const chunk = bytes.subarray(0, PROVIDER_ACCOUNT_RELAY_CHUNK_BYTES);
        current.pending = bytes.length > chunk.length ? bytes.subarray(chunk.length) : undefined;
        return { done: false, data: Buffer.from(chunk).toString("base64") };
      } catch {
        await cancel(id);
        throw new Error("OAuth relay response unavailable");
      } finally {
        current.reading = false;
      }
    },
    cancel,
  };

  async function dispatch(request: ProviderAccountRelayOpen, body: Buffer, signal: AbortSignal) {
    if (request.apiKeyRelay) {
      if (!apiKeyRelay || request.routingInvocation) throw new Error("API Key relay unavailable");
      const { keyId, ...endpoint } = request.apiKeyRelay;
      const target = providerApiRelayTargetSchema.parse({
        providerId: request.channelId,
        modelId: request.modelId,
        protocol: request.protocol,
        ...endpoint,
      });
      return apiKeyRelay.send(
        target,
        new Request("https://api-relay.invalid", {
          method: "POST",
          headers: { ...request.headers, "content-type": "application/json" },
          body: new Uint8Array(body),
          signal,
        }),
        keyId,
      );
    }
    // 修复：远端与桌面分属不同时钟域；在跨机入口兜底剥离远端 createdAt，
    // 兼容未升级的旧远端 server bundle，并保持桌面 RoutingScheduler 幂等 fingerprint 稳定。
    const auth = await accounts.resolveRequestAuth(
      request.channelId,
      request.modelId,
      request.protocol,
      request.sessionId,
      stripCrossHostRoutingClock(request.routingInvocation),
    );
    signal.throwIfAborted();
    for (const [id, item] of feedback) if (item.expires <= Date.now()) feedback.delete(id);
    if (auth.routingFeedback)
      feedback.set(request.requestId, { expires: Date.now() + 5 * 60_000, auth });
    // 修复：远端 OAuth 目录原先缺少账号事实；调用复用本机 owner，不能复制凭据或本机 localhost。
    return fetch(`${auth.baseURL}${paths[auth.protocol]}`, {
      method: "POST",
      headers: {
        ...request.headers,
        "content-type": "application/json",
        authorization: `Bearer ${auth.apiKey}`,
      },
      body,
      signal,
    });
  }
  return {
    service,
    dispose() {
      disposed = true;
      feedback.clear();
      for (const id of requests.keys()) void cancel(id);
    },
  };
}
