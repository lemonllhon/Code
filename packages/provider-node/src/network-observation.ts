import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";

export type ProviderNetworkMilestone = "network_prepare" | "transport_dispatch" | "http_send";
export interface ProviderNetworkObservation {
  run<T>(operation: () => T): T;
  finish(): void;
}
interface Scope {
  active: boolean;
  publish?: (event: ProviderNetworkMilestone) => void;
  seen: Set<ProviderNetworkMilestone>;
}
const MAX_OBSERVATIONS = 128;
const MAX_REQUEST_ID_LENGTH = 128;
const context = new AsyncLocalStorage<Scope>();
const requests = new WeakMap<object, Scope>();
const scopes = new Map<string, Scope>();
const created = channel("undici:request:create");
const sending = channel("undici:client:sendHeaders");
let observers = 0;
const noop: ProviderNetworkObservation = { run: (operation) => operation(), finish() {} };

function publish(scope: Scope, event: ProviderNetworkMilestone): void {
  if (!scope.active || scope.seen.has(event)) return;
  scope.seen.add(event);
  try {
    scope.publish?.(event);
  } catch {
    /* Undici 诊断回调抛错会影响进程，必须隔离观察者。 */
  }
}
function requestFrom(message: unknown): object | undefined {
  if (!message || typeof message !== "object" || !("request" in message)) return;
  const request = message.request;
  if (!request || typeof request !== "object") return;
  // CONNECT 是代理握手，不是模型 HTTP 请求。弱关联从不保存 header、正文或 socket。
  if ("method" in request && request.method === "CONNECT") return;
  return request;
}
const onCreate = (message: unknown) => {
  try {
    const request = requestFrom(message);
    if (!request || !("headers" in request) || !Array.isArray(request.headers)) return;
    // H2 排队回调可能沿用首条连接的 ALS；只认原 SDK 已设置的随机关联 ID。
    const headers: unknown[] = request.headers;
    for (let i = 0; i + 1 < headers.length; i += 2) {
      const name = headers[i];
      if (typeof name !== "string" || name.toLowerCase() !== "x-request-id") continue;
      const id = headers[i + 1];
      const scope = typeof id === "string" ? scopes.get(id) : undefined;
      if (scope?.active && scope.seen.has("transport_dispatch")) requests.set(request, scope);
      break;
    }
  } catch {
    /* 非预期诊断消息不能影响请求。 */
  }
};
const onSend = (message: unknown) => {
  try {
    const request = requestFrom(message);
    const scope = request && requests.get(request);
    if (scope) publish(scope, "http_send");
  } catch {
    /* 观测只读，不能影响底层发送。 */
  }
};

/** 只在本次受观测的模型调用期间订阅，最后一个 scope 结束即解绑。 */
export function createProviderNetworkObservation(
  requestId: string,
  observer: (event: ProviderNetworkMilestone) => void,
): ProviderNetworkObservation {
  if (
    !requestId ||
    requestId.length > MAX_REQUEST_ID_LENGTH ||
    observers >= MAX_OBSERVATIONS ||
    scopes.has(requestId)
  )
    return noop;
  const scope: Scope = { active: true, publish: observer, seen: new Set() };
  scopes.set(requestId, scope);
  if (observers++ === 0) {
    created.subscribe(onCreate);
    sending.subscribe(onSend);
  }
  return {
    run: (operation) => context.run(scope, operation),
    finish() {
      if (!scope.active) return;
      scope.active = false;
      scope.publish = undefined;
      scopes.delete(requestId);
      if (--observers === 0) {
        created.unsubscribe(onCreate);
        sending.unsubscribe(onSend);
      }
    },
  };
}

/** 原网络 owner 在准备和真实 fetch 边界调用；未启用时不建立任何观测资源。 */
export function observeProviderNetworkPreparation() {
  const scope = context.getStore();
  if (!scope?.active) return undefined;
  publish(scope, "network_prepare");
  return {
    dispatch<T>(operation: () => T): T {
      publish(scope, "transport_dispatch");
      return operation();
    },
  };
}
