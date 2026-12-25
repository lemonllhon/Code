import type {
  AuthDriver,
  AuthDriverContext,
  AuthModel,
  AuthWireProtocol,
} from "@lcode/provider-node";
import { resolveProviderAccountRoutes } from "./providerAccountRouting.js";
import type { ProviderAccountScheduler } from "./providerAccountScheduler.js";
import type { ProviderAccountQuotas } from "./providerAccountQuotas.js";
import { PROVIDER_ROUTING_FAILOVER_HEADER, type RoutingInvocation } from "@lcode/shared";
import { RoutingError } from "@lcode/provider";
import { normalizeContentRefusalResponse } from "@lcode/provider-node";
import { normalizeAccountQuotaResponse } from "./providerAccountFailover.js";
interface PoolAccount {
  connectionId: string;
  channelId: string;
  enabled: boolean;
  generation: number;
  models: readonly AuthModel[];
}
interface PoolHost<T extends PoolAccount> {
  read(): Promise<T[]>;
  driver(account: T): Promise<AuthDriver>;
  context(account: T, signal: AbortSignal): AuthDriverContext;
  track(id: string): AbortController;
  untrack(id: string, controller: AbortController): void;
  preferred: Map<string, string>;
  withAccountLock<R>(account: T, operation: () => Promise<R>, shared?: boolean): Promise<R>;
}
interface PoolRequestScope {
  channelId: string;
  modelId: string;
  protocol: AuthWireProtocol;
  sessionId?: string;
  routingInvocation?: RoutingInvocation;
}

/**
 * 推导驱动层的供应商会话隔离键。
 *
 * 根因：此前 `compact`、标题、记忆提取、工具内部模型调用与并发子代理共用根会话的
 * `[workspaceKey, remoteSessionId, sessionId]`；在 `antigravity-cli` 等有状态 CLI/ACP
 * 驱动上，mid_turn compact 与主对话前缀相同，会命中主对话的 `sessionScope` / `convKey`
 * 并触发 `reclaimStaleTurn` 杀掉等待 MCP 工具结果的主 `Proc`、清空 `epoch.tools`，导致后续
 * 主对话工具续接返回 409。
 *
 * 修复依据：根会话主对话维持既有三元组不破坏缓存与续接；子代理（`actorId !== sessionId`）
 * 与非主对话辅助请求（`sessionScopeLane`）各自追加独立隔离段。
 */
function resolveDriverRequestSessionKey(
  invocation: RoutingInvocation | undefined,
  ticketSessionKey: string | undefined,
): string | undefined {
  if (!invocation) return ticketSessionKey;
  const trimmedActorId = invocation.actorId?.trim();
  const childActorId =
    trimmedActorId && trimmedActorId !== invocation.sessionId ? trimmedActorId : undefined;
  const lane = invocation.sessionScopeLane?.trim() || undefined;
  if (!childActorId && !lane) {
    return JSON.stringify([
      invocation.workspaceKey,
      invocation.remoteSessionId ?? null,
      invocation.sessionId,
    ]);
  }
  return JSON.stringify([
    invocation.workspaceKey,
    invocation.remoteSessionId ?? null,
    invocation.sessionId,
    ...(childActorId ? ["actor", childActorId] : []),
    ...(lane ? ["lane", lane] : []),
  ]);
}
export async function executeProviderAccountPool<T extends PoolAccount>(
  host: PoolHost<T>,
  scope: PoolRequestScope,
  request: Request,
  {
    routing,
    quotas,
    assertTicketFresh,
  }: {
    routing?: ProviderAccountScheduler;
    quotas?: Pick<ProviderAccountQuotas, "prepareRouting" | "routingRetryAt">;
    assertTicketFresh?: (stage: string) => void;
  } = {},
): Promise<Response> {
  const {
    channelId,
    modelId,
    protocol,
    sessionId: ticketSessionKey,
    routingInvocation: invocation,
  } = scope;
  request.signal.throwIfAborted();
  let routes = resolveProviderAccountRoutes(await host.read(), channelId, modelId, protocol);
  if (routing) {
    await routing.requireCapability(channelId, invocation);
    await quotas?.prepareRouting(
      routes.map(({ account }) => account.connectionId),
      request.signal,
    );
    request.signal.throwIfAborted();
    // 额度读取可能已 CAS 轮换凭据或退休账号；准入必须使用读取后的当前候选。
    routes = resolveProviderAccountRoutes(await host.read(), channelId, modelId, protocol);
  }
  // 在预留前一次性取得原始字节，供本地判定和最终唯一派发复用。读取中断不能遗留预留。
  const sharedBody = routes.length > 0 ? await request.arrayBuffer() : undefined;
  request.signal.throwIfAborted();
  assertTicketFresh?.("before-reservation");
  const selected = await routing
    ?.reserve(channelId, routes, request, invocation, Boolean(assertTicketFresh), sharedBody)
    .catch((error) => {
      const retryAt = quotas?.routingRetryAt(routes.map(({ account }) => account.connectionId));
      if (error instanceof RoutingError && error.code === "reserve-unverifiable" && retryAt) {
        // 临时额度读取失败有确定恢复时机，不能当作永久拒绝；交回原 Runner 等待，Host 不重放 POST。
        throw new RoutingError("route-cooling", {
          cause: error,
          scope: "account",
          phase: "admission",
          dispatch: "unsent",
          recoveryState: "cooling",
          retryAt,
        });
      }
      throw error;
    });
  if (selected)
    routes = routes.filter((route) => route.account.connectionId === selected.lease.routeId);
  // 会话工具轮次沿用自己的成功账号，其他会话的切换不能改变当前CLI工具归属。
  const poolKey = JSON.stringify([ticketSessionKey, channelId, protocol, modelId]);
  const preferred = selected ? undefined : host.preferred.get(poolKey);
  routes.sort(
    (a, b) =>
      Number(b.account.connectionId === preferred) - Number(a.account.connectionId === preferred),
  );
  for (const [index, { account, model }] of routes.entries()) {
    let transferred = false;
    let dispatched = false;
    const controller = host.track(account.connectionId);
    const signal = AbortSignal.any([request.signal, controller.signal]);
    try {
      request.signal.throwIfAborted();
      const suffix =
        protocol === "anthropic-messages"
          ? "/messages"
          : protocol === "openai-responses"
            ? "/responses"
            : "/chat/completions";
      const upstream = model.baseURL.replace(/\/+$/u, "") + suffix;
      const initialDriver = await host.driver(account);
      let response = await host.withAccountLock(
        account,
        async () => {
          signal.throwIfAborted();
          const driver = await host.driver(account);
          if (selected && !driver.routingSingleAttempt)
            throw new RoutingError("routing-capability-required");
          const body = sharedBody!;
          await selected?.validate();
          signal.throwIfAborted();
          assertTicketFresh?.("before-dispatch");
          if (selected && !selected.lease.dispatch())
            throw new RoutingError("attempt-already-dispatched");
          dispatched = true;
          const headers = new Headers(request.headers);
          headers.delete("x-lcode-session-id");
          return driver.fetch(
            new Request(upstream, {
              method: "POST",
              headers,
              body,
              signal,
            }),
            {
              ...host.context(account, signal),
              // 驱动回收后内存目录可能为空。始终按所选账号传入模型，手动模型仅借用端点。
              requestModel: account.models.find(
                (candidate) => candidate.id === modelId && candidate.protocol === protocol,
              ),
              requestTurnKey: invocation?.turnId,
              requestWorkspaceKey: invocation?.workspaceKey,
              // 复用已校验的路由身份；按子代理 actorId 与辅助请求 lane 隔离供应商会话态，
              // 避免 compact/sidecar/子代理覆盖主对话正在等待续接的 CLI/ACP 会话。
              requestSessionKey: resolveDriverRequestSessionKey(invocation, ticketSessionKey),
              ...(invocation?.allowDetachedToolContinuation
                ? { allowDetachedToolContinuation: true }
                : {}),
              ...(selected ? { routingSingleAttempt: true } : {}),
            },
          );
        },
        initialDriver.concurrentAccountRequests === true,
      );
      // 原生与插件驱动共享错误事实；内容拒绝不能先被 Host 标成鉴权失效或切换账号。
      response = await normalizeContentRefusalResponse(response, channelId);
      response = selected
        ? await selected.normalizeResponse(response)
        : await normalizeAccountQuotaResponse(response, channelId, undefined, Date.now());
      // WorkBuddy 渠道拒绝、结构化内容审查拒答与 Cursor Free 模型限制均不永久封禁整个账号。
      const contentRefused = response.headers.has("x-lcode-content-refusal");
      const cursorModelRefused =
        channelId === "cursor" &&
        response.status === 403 &&
        response.headers.get("x-lcode-cursor-model-refusal") === "true";
      const workBuddyRequestRejected =
        contentRefused ||
        cursorModelRefused ||
        ((channelId === "workbuddy" || channelId === "workbuddy-ai") &&
          response.headers.get("x-lcode-workbuddy-request-rejection") === "true");
      // Copilot / Cursor Free 目录可能给账号列出不可调用的模型；仅对驱动确认的模型拒绝尝试同模型的另一账号。
      const modelRefused =
        cursorModelRefused ||
        (channelId === "copilot" &&
          response.status === 400 &&
          response.headers.get("x-zcode-model-refused") === "true");
      selected?.observeHeaders(response, {
        requestRejected: workBuddyRequestRejected,
        modelRefused,
      });
      if (
        ([401, 402, 403, 429, 500, 502, 503, 504].includes(response.status) || modelRefused) &&
        !workBuddyRequestRejected &&
        !selected &&
        index < routes.length - 1
      ) {
        await response.body?.cancel();
        continue;
      }
      if (!selected && response.ok) host.preferred.set(poolKey, account.connectionId);
      const headers = new Headers(response.headers);
      headers.delete("x-zcode-model-refused");
      headers.delete("x-lcode-cursor-model-refusal");
      headers.delete("x-lcode-zcode-plan-refusal");
      headers.delete("x-lcode-workbuddy-request-rejection");
      headers.delete("x-lcode-content-refusal");
      headers.delete("x-lcode-concurrency-limit");
      headers.delete(PROVIDER_ROUTING_FAILOVER_HEADER);
      headers.set("x-zcode-connection-id", account.connectionId);
      if (selected) {
        headers.set("x-zcode-routing-strategy", selected.plan.effectiveStrategy);
        headers.set("x-zcode-routing-reason", selected.plan.fallbackReason ?? selected.plan.reason);
        if (
          selected.canFailover(
            response,
            {
              requestRejected: workBuddyRequestRejected,
              modelRefused,
            },
            sharedBody,
          )
        ) {
          headers.set(PROVIDER_ROUTING_FAILOVER_HEADER, "account");
        }
      }
      const original = response.body;
      const reader = original?.getReader();
      let cancellation: Promise<void> | undefined;
      let finished = false;
      const finish = (success: boolean) => {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", abort);
        selected?.finish(account, response, success, workBuddyRequestRejected, modelRefused);
        host.untrack(account.connectionId, controller);
      };
      // pending read 变成 done 早于底层 cancel 完成，不能据此提前返还并发容量。
      const cancelPhysical = (reason?: unknown) =>
        (cancellation ??= (reader?.cancel(reason) ?? Promise.resolve()).finally(() =>
          finish(false),
        ));
      const abort = () => {
        void cancelPhysical(signal.reason).catch(() => {});
      };
      if (reader) {
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      }
      // 持续流的取消必须活到body关闭，不能在收到HTTP headers时释放。
      const stream = reader
        ? new ReadableStream<Uint8Array>({
            pull: async (output) => {
              try {
                const chunk = await reader.read();
                if (chunk.done) {
                  if (!cancellation) finish(response.ok && !signal.aborted);
                  output.close();
                } else output.enqueue(chunk.value);
              } catch (error) {
                if (!cancellation) finish(false);
                output.error(error);
              }
            },
            cancel: async () => {
              controller.abort();
              await cancelPhysical();
            },
          })
        : null;
      if (!stream) finish(response.ok);
      transferred = true;
      return new Response(stream, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (error) {
      if (selected || request.signal.aborted || index === routes.length - 1) throw error;
    } finally {
      if (!transferred) {
        if (selected) {
          if (dispatched) selected.finish(account);
          else selected.lease.cancel();
        }
        host.untrack(account.connectionId, controller);
      }
    }
  }
  return new Response(
    JSON.stringify({ error: { message: "No enabled OAuth account supports this model" } }),
    { status: 403, headers: { "content-type": "application/json" } },
  );
}
