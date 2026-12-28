import {
  RoutingScheduler,
  RoutingRecovery,
  RoutingError,
  readRoutingCacheFacts,
  type RoutingCacheFacts,
  type RoutingCandidate,
  type ProviderRoutingPolicy,
} from "@lcode/provider";
import { planAccountRequest } from "./providerAccountRouting.js";
import { routingInvocationSchema, type RoutingInvocation, type RoutingUsage } from "@lcode/shared";
import {
  type RoutingAccount as Account,
  type AccountModelRoute as Route,
  buildAccountActualDemands,
  isChannelRecoveryResource,
  providerAccountRoutingWindows,
  resolveAffectedRecoveryResources,
} from "./providerAccountRoutingWindows.js";
import { ProviderRoutingFeedback } from "./providerRoutingFeedback.js";
import { forgetAccountRoutingState } from "./providerAccountCleanup.js";
import type { ProviderAccountQuotas } from "./providerAccountQuotas.js";
import { codexCreditHint, recoverAccountCredit } from "./providerAccountCreditRecovery.js";
import {
  canFailoverOAuthRoute,
  isAccountRouteBlocked,
  isConfirmedAccountRejection,
  normalizeAccountQuotaResponse,
  recordAccountRejection,
  resolveCreditFailureDelayMs,
} from "./providerAccountFailover.js";

/** 唯一 ProviderAccounts 的调度状态；额度只读原 cache，既不发 quota 请求也不写额度事实。 */
export class ProviderAccountScheduler {
  private readonly schedulers = new Map<string, { signature: string; owner: RoutingScheduler }>();
  private readonly blocked = new Map<
    string,
    { channel: string; generation: number; credentialGeneration?: number; until: number }
  >();
  private readonly recovery = new RoutingRecovery();
  private readonly cacheFacts = new Map<string, RoutingCacheFacts>();
  private readonly now: () => number;
  private readonly feedback: ProviderRoutingFeedback;
  constructor(
    readonly readPolicy: (channelId: string) => Promise<ProviderRoutingPolicy | null | undefined>,
    private readonly quotas: Pick<ProviderAccountQuotas, "peek">,
    options: { now?: () => number } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.feedback = new ProviderRoutingFeedback(this.now);
  }

  async requireCapability(_channel: string, invocation?: RoutingInvocation): Promise<boolean> {
    if (!invocation) throw new RoutingError("routing-capability-required");
    routingInvocationSchema.parse(invocation);
    return true;
  }

  async reserve<T extends Account>(
    channel: string,
    routes: readonly Route<T>[],
    request: Request,
    invocation?: RoutingInvocation,
    hasHostTicket = false,
    sharedBody?: ArrayBuffer,
  ) {
    const { signal } = request;
    const currentPolicy = async (): Promise<ProviderRoutingPolicy> => ({
      version: 1,
      strategy: (await this.readPolicy(channel))?.strategy ?? "reliable-first",
    });
    const policy = await currentPolicy();
    if (!invocation) throw new RoutingError("routing-capability-required");
    const context = routingInvocationSchema.parse(invocation);
    const signature = JSON.stringify(policy);
    let entry = this.schedulers.get(channel);
    if (!entry) {
      entry = { signature, owner: new RoutingScheduler(policy, { now: this.now }) };
      this.schedulers.set(channel, entry);
    } else if (entry.signature !== signature) {
      entry.owner.setPolicy(policy);
      entry.signature = signature;
    }
    const now = this.now(),
      demands: Record<string, number> = {};
    const providerKey = JSON.stringify(["provider", channel]);
    if (routes.length && !this.recovery.available([providerKey], now))
      throw new RoutingError("route-cooling", {
        scope: "provider",
        phase: "admission",
        dispatch: "unsent",
        retryAt: this.recovery.retryAt([providerKey]),
      });
    const recoveryKeys = new Map<
      string,
      { all: string[]; account: string; provider: string; model: string; shared: string[] }
    >();
    const cacheKey = (id: string) =>
      JSON.stringify([
        channel,
        id,
        routes.find((r) => r.account.connectionId === id)?.account.routingEpoch ?? 0,
        routes[0]?.model.protocol,
        routes[0]?.model.id,
      ]);
    const isBlocked = (account: T, model: Route<T>["model"], at: number) =>
      isAccountRouteBlocked(this.blocked, account, model, at);
    const candidates: RoutingCandidate[] = routes.map(({ account, model }) => {
      const storedCache = this.cacheFacts.get(cacheKey(account.connectionId));
      const cache = storedCache && storedCache.validUntil > now ? storedCache : undefined;
      const cached = this.quotas.peek(
        account.connectionId,
        account.generation,
        account.routingEpoch,
      );
      const { windows, rateLimitAllowed } = providerAccountRoutingWindows(
        channel,
        account.connectionId,
        model,
        cached,
        demands,
        now,
      );
      const blocked = isBlocked(account, model, now);
      const modelKey = JSON.stringify([
        channel,
        account.connectionId,
        account.routingEpoch ?? 0,
        model.protocol,
        model.id,
      ]);
      const shared = windows
        .filter((window) => window.shared)
        .map((window) => JSON.stringify(["pool", window.resourceId]));
      const accountKey = JSON.stringify([
        "account",
        channel,
        account.connectionId,
        account.routingEpoch ?? 0,
      ]);
      const all = [providerKey, accountKey, modelKey, ...shared];
      recoverAccountCredit(channel, this.recovery, accountKey, cached, now);
      recoveryKeys.set(account.connectionId, {
        all,
        account: accountKey,
        provider: providerKey,
        model: modelKey,
        shared: shared.length ? shared : [providerKey],
      });
      return {
        id: account.connectionId,
        generation: String(account.routingEpoch ?? 0),
        windows,
        availableAt: this.recovery.retryAt(all),
        portability: model.routingPortability ?? cache?.portability ?? "unknown",
        cacheGroupId: cache?.groupId,
        cacheSwitchCost: cache?.switchCost,
        ...(!this.recovery.available(all, now) || blocked
          ? { unavailable: "route-cooling" }
          : rateLimitAllowed === false
            ? { unavailable: "quota-exhausted" }
            : {}),
      };
    });
    const { input, plan, canTransfer } = planAccountRequest(
      entry.owner,
      candidates,
      context,
      channel,
      routes[0]?.model,
      demands,
      signal,
      hasHostTicket,
      sharedBody,
    );
    let accountFailover = false;
    let rejectionConfirmed = false;
    let responseCache: RoutingCacheFacts | undefined;
    const original = entry.owner.reserve(candidates, input, plan.revision);
    const resources = recoveryKeys.get(original.routeId)!;
    const affected = (scope: string | undefined, status: number) =>
      resolveAffectedRecoveryResources(resources, scope, status);
    const permit = this.recovery.reserve(
      resources.all,
      JSON.stringify([channel, original.sequence]),
      now,
    );
    let feedbackHandle: ReturnType<ProviderRoutingFeedback["retain"]> | undefined;
    const lease = {
      ...original,
      dispatch: () => {
        this.recovery.dispatch(permit, this.now());
        try {
          return original.dispatch();
        } catch (error) {
          this.recovery.rollbackUnsent(permit);
          throw error;
        }
      },
      cancel: () => {
        original.cancel();
        this.recovery.cancel(permit);
        feedbackHandle?.cancel();
      },
      finish: (result: Parameters<typeof original.finish>[0]) => {
        original.finish(result);
        this.recovery.finish(permit, result.outcome ?? "unknown", this.now());
        feedbackHandle?.finish();
      },
      observeUsage: (result: Parameters<typeof original.observeUsage>[0]) => {
        original.observeUsage(result);
        this.recovery.observe(permit, result.outcome, this.now());
      },
    };
    const selected = candidates.find((candidate) => candidate.id === lease.routeId)!;
    const selectedRoute = routes.find((route) => route.account.connectionId === lease.routeId)!;
    const selectedAccount = selectedRoute.account;
    const quota = () =>
      this.quotas.peek(
        selectedAccount.connectionId,
        selectedAccount.generation,
        selectedAccount.routingEpoch,
      );
    const creditFailure = (scope?: string) => {
      const at = this.now();
      this.recovery.fail(
        permit,
        affected(scope ?? "key", 402),
        at + resolveCreditFailureDelayMs(channel, undefined, at),
        channel === "codex" && (!scope || scope === "key") ? codexCreditHint(quota()) : undefined,
      );
    };
    const recordRejection = (
      account: T,
      response: Response,
      flags?: { requestRejected?: boolean; modelRefused?: boolean },
    ) => {
      rejectionConfirmed = isConfirmedAccountRejection(response);
      recordAccountRejection({
        channel,
        account,
        model: selectedRoute.model,
        response,
        recovery: this.recovery,
        permit,
        blocked: this.blocked,
        resources,
        affected,
        quota,
        now: this.now(),
        flags,
      });
    };
    try {
      feedbackHandle = this.feedback.retain(JSON.stringify(context), (usage) => {
        const actualDemands = buildAccountActualDemands(selected.windows, usage);
        if (usage.statusCode === 429 || (usage.statusCode !== undefined && usage.statusCode >= 500))
          this.recovery.fail(
            permit,
            affected(usage.rateLimitScope, usage.statusCode),
            this.now() + (usage.retryAfterMs ?? 1000),
          );
        if (usage.statusCode === 402 && usage.rateLimitScope !== "request")
          creditFailure(usage.rateLimitScope);
        lease.observeUsage({
          outcome: usage.outcome,
          statusCode: usage.statusCode,
          // 用量可能早于物理流结束，不能让按状态码推断的反馈绕过驱动明确的回执不确定标志。
          replaySafeFailure: rejectionConfirmed && !signal.aborted && usage.replaySafeFailure,
          workUnits: usage.workUnits,
          ...(Object.keys(actualDemands).length ? { actualDemands } : {}),
        });
      });
    } catch (error) {
      lease.cancel();
      throw error;
    }
    return {
      lease,
      plan,
      normalizeResponse: (response: Response) =>
        normalizeAccountQuotaResponse(response, channel, quota(), this.now()),
      observeHeaders: (
        response: Response,
        flags?: { requestRejected?: boolean; modelRefused?: boolean },
      ) => {
        // 在响应头阶段登记账号/模型冷却与阻断；Agent 反馈与物理结束按 permit 幂等，不会重复延长。
        recordRejection(selectedAccount, response, flags);
        responseCache = readRoutingCacheFacts(response.headers, this.now());
        if (responseCache) this.cacheFacts.set(cacheKey(lease.routeId), responseCache);
      },
      canFailover: (
        response: Response,
        flags?: { requestRejected?: boolean; modelRefused?: boolean },
        bytes?: ArrayBuffer,
      ) => {
        if (
          responseCache?.portability === "account-bound" ||
          responseCache?.portability === "provider-session-bound"
        )
          return false;
        const at = this.now();
        accountFailover = canFailoverOAuthRoute({
          canTransfer: () => canTransfer(bytes),
          owner: entry.owner,
          candidates,
          selectedRouteId: lease.routeId,
          request: input,
          response,
          resources,
          flags,
          providerAvailable: this.recovery.available([providerKey], at),
          isUnavailable: (id) => {
            const route = routes.find((item) => item.account.connectionId === id);
            const keys = recoveryKeys.get(id);
            return Boolean(
              !route ||
              !keys ||
              !this.recovery.available(keys.all, at) ||
              isBlocked(route.account, route.model, at),
            );
          },
        });
        return accountFailover;
      },
      validate: async () => {
        if (JSON.stringify(await currentPolicy()) !== signature) {
          lease.cancel();
          throw new RoutingError("policy-conflict");
        }
      },
      finish: (
        account: T,
        response?: Response,
        success = false,
        requestRejected = false,
        modelRefused = false,
      ) => {
        if (response) recordRejection(account, response, { requestRejected, modelRefused });
        // 已进入物理调用后无响应的失败仍需冷却；保留未知消费，不能靠下一请求直接重试失效连接。
        if (!response && !signal.aborted)
          this.recovery.fail(permit, [resources.model], this.now() + 1000);
        lease.finish({
          statusCode: response?.status,
          portability: responseCache?.portability,
          accountFailover,
          outcome: signal.aborted ? "cancelled" : success ? "unknown" : "failed",
          replaySafeFailure: rejectionConfirmed && !signal.aborted,
          ...(success
            ? {
                cacheUntil:
                  this.cacheFacts.get(cacheKey(lease.routeId))?.validUntil ??
                  (selectedRoute.model.routingCacheTtlMs
                    ? this.now() + selectedRoute.model.routingCacheTtlMs
                    : 0),
              }
            : {}),
        });
      },
    };
  }

  observeUsage(invocation: RoutingInvocation, usage: RoutingUsage): void {
    this.feedback.observe(JSON.stringify(routingInvocationSchema.parse(invocation)), usage);
  }

  readDiagnostics(channel: string) {
    const owner = this.schedulers.get(channel)?.owner;
    if (!owner) return null;
    const filter = (id: string) => isChannelRecoveryResource(channel, id);
    const now = this.now();
    let blockedCount = 0;
    // 修复：按渠道统计未过期鉴权阻断，避免跨渠道串扰或已删除账号长期污染 blockedCount。
    for (const block of this.blocked.values())
      if (block.channel === channel && block.until > now) blockedCount++;
    return {
      asOf: now,
      owner: owner.readDiagnostics(),
      feedback: this.feedback.inspect(),
      recovery: this.recovery.inspect(now, 0, 100, filter),
      recoveryCount: this.recovery.count(filter),
      recoveryTruncated: this.recovery.count(filter) > 100,
      blockedCount,
    };
  }

  forgetAccount(connectionId: string): void {
    forgetAccountRoutingState(this.blocked, this.cacheFacts, this.recovery, connectionId);
  }

  dispose(): void {
    for (const entry of this.schedulers.values()) entry.owner.dispose();
    this.schedulers.clear();
    this.blocked.clear();
    this.recovery.clear();
    this.cacheFacts.clear();
    this.feedback.clear();
  }
}
