import {
  CoreErrorType,
  createCoreError,
  type PermissionBrokerPort,
  type PermissionBrokerRequest,
  type PermissionBrokerRequestOptions,
  type PermissionBrokerResult,
} from "../deps.js";
import {
  buildSubagentInteractionOrigin,
  type SubagentInteractionOriginContext,
} from "../../subagent/interaction-origin.js";

interface SubagentInteractionBrokerContext extends SubagentInteractionOriginContext {
  parentToolCallId?: PermissionBrokerRequest["toolCallId"] | string;
}

interface InteractionWaiter {
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  onAbort: () => void;
}

interface SessionInteractionQueue {
  active: boolean;
  waiters: InteractionWaiter[];
}

// 标记由本函数包装的 broker；多层嵌套时只在最外层（贴近 UI/协议的根 broker）串行化一次，避免自死锁。
const wrappedInteractionBrokers = new WeakSet<PermissionBrokerPort>();
const rootBrokerSessionQueues = new WeakMap<
  PermissionBrokerPort,
  Map<string, SessionInteractionQueue>
>();

function acquireRootInteractionSlot(
  rootBroker: PermissionBrokerPort,
  sessionKey: string,
  signal?: AbortSignal,
): Promise<() => void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ??
        createCoreError(CoreErrorType.ToolCancelled, "Subagent interaction cancelled"),
    );
  }
  let bySession = rootBrokerSessionQueues.get(rootBroker);
  if (!bySession) {
    bySession = new Map();
    rootBrokerSessionQueues.set(rootBroker, bySession);
  }
  let queue = bySession.get(sessionKey);
  if (!queue) {
    queue = { active: false, waiters: [] };
    bySession.set(sessionKey, queue);
  }
  const activeQueue = queue;
  const activeBySession = bySession;

  const createRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = activeQueue.waiters.shift();
      if (next) {
        next.signal?.removeEventListener("abort", next.onAbort);
        next.resolve(createRelease());
        return;
      }
      activeQueue.active = false;
      activeBySession.delete(sessionKey);
    };
  };

  if (!activeQueue.active) {
    activeQueue.active = true;
    return Promise.resolve(createRelease());
  }

  return new Promise<() => void>((resolve, reject) => {
    const waiter: InteractionWaiter = {
      resolve,
      reject,
      signal,
      onAbort: () => {
        const index = activeQueue.waiters.indexOf(waiter);
        if (index >= 0) activeQueue.waiters.splice(index, 1);
        signal?.removeEventListener("abort", waiter.onAbort);
        reject(
          signal?.reason ??
            createCoreError(CoreErrorType.ToolCancelled, "Subagent interaction cancelled"),
        );
      },
    };
    signal?.addEventListener("abort", waiter.onAbort, { once: true });
    activeQueue.waiters.push(waiter);
  });
}

export function createSubagentInteractionBroker(
  parentBroker: PermissionBrokerPort,
  context: SubagentInteractionBrokerContext,
): PermissionBrokerPort {
  const serializeAtRoot = !wrappedInteractionBrokers.has(parentBroker);
  const broker: PermissionBrokerPort = {
    async requestPermission(
      request: PermissionBrokerRequest,
      options?: PermissionBrokerRequestOptions,
    ): Promise<PermissionBrokerResult> {
      // 子 agent 的 permission / AskUserQuestion / ExitPlanMode 都需要父 task 的 UI 响应；
      // broker request 对外路由到父 session，origin 保留 child 归属，便于 UI 与日志识别来源。
      //
      // 本包装可以叠加。`sessionId` 由**外层**（离客户端更近的一层）
      // 最后改写，所以任意深度最终都落到根会话；`origin` 反过来保留**内层**已有值，
      // 归属永远是真正发起请求的那个子代理，不会被外层覆盖成中间层。
      const forwarded: PermissionBrokerRequest = {
        ...request,
        sessionId: context.parentSessionId,
        origin: request.origin ?? buildSubagentInteractionOrigin(context, request.turnId),
      };
      if (!serializeAtRoot) {
        return parentBroker.requestPermission(forwarded, options);
      }
      // 根因：多个并发子代理同时请求权限/交互时会交错弹窗打断用户；
      // 修复：在根 broker 边界按父 sessionId 做 FIFO 串行排队，且支持取消立即出队。
      const release = await acquireRootInteractionSlot(
        parentBroker,
        String(context.parentSessionId),
        options?.signal,
      );
      try {
        return await parentBroker.requestPermission(forwarded, options);
      } finally {
        release();
      }
    },
  };
  wrappedInteractionBrokers.add(broker);
  return broker;
}
