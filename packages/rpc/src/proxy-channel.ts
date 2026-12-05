/**
 * Layer 5: ProxyChannel —— 服务自动代理（杀手锏）
 *
 * 这是让 VS Code 开发者效率极高的关键抽象。
 *
 * 没有 ProxyChannel 时，你需要为每个服务手写 IServerChannel：
 *   class FileServiceChannel implements IServerChannel {
 *     call(ctx, command, arg) {
 *       switch (command) {
 *         case 'readFile': return this.service.readFile(arg[0]);
 *         case 'writeFile': return this.service.writeFile(arg[0], arg[1]);
 *         // ... 每个方法都要手动映射
 *       }
 *     }
 *   }
 *
 * 有了 ProxyChannel，一行代码搞定：
 *   const channel = ProxyChannel.fromService(fileService);
 *   // 自动把所有方法映射为 call，所有 on* 事件映射为 listen
 *
 * 客户端同样一行：
 *   const fileService = ProxyChannel.toService<IFileService>(channel);
 *   await fileService.readFile(uri);  // 就像调用本地方法！
 *
 * 原理：
 * - fromService: 遍历 service 的属性，方法 → call，on* 事件 → listen
 * - toService: 利用 ES6 Proxy 拦截属性访问，自动分派到 call/listen
 */

import { Event, Emitter, IDisposable, DisposableStore, CancellationToken } from "./foundation.js";
import { IChannel, IServerChannel } from "./channels.js";

// ============================================================================
// ProxyChannel
// ============================================================================

export namespace ProxyChannel {
  /**
   * 服务端：把一个 service 对象自动包装为 IServerChannel
   *
   * 约定：
   * - 以 on + 大写字母开头的属性视为事件 (如 onDidChange)
   * - 以 onDynamic + 大写字母开头的视为动态事件（方法，调用后返回事件）
   * - 其他方法视为 RPC 方法
   */
  export function fromService<TContext>(
    service: unknown,
    _disposables?: DisposableStore,
  ): IServerChannel<TContext> {
    const handler = service as { [key: string]: unknown };

    // 预缓存所有事件并 buffer
    const eventMap = new Map<string, Event<unknown>>();
    for (const key in handler) {
      if (isEvent(key) && !isDynamicEvent(key) && typeof handler[key] === "function") {
        // 把事件 buffer 化：即使没人订阅，事件也不会丢失
        eventMap.set(key, bufferEvent(handler[key] as Event<unknown>));
      }
    }

    return {
      listen<T>(_ctx: TContext, event: string, arg?: any): Event<T> {
        // 先查缓存
        const cached = eventMap.get(event);
        if (cached) {
          return cached as Event<T>;
        }

        const target = handler[event];
        if (typeof target === "function") {
          // 动态事件：onDynamicXxx(arg) 返回一个 Event
          if (isDynamicEvent(event)) {
            return target.call(handler, arg);
          }
          // 延迟发现的事件（Proxy 服务可能不会在 for-in 中出现）
          if (isEvent(event)) {
            eventMap.set(event, bufferEvent(handler[event] as Event<unknown>));
            return eventMap.get(event) as Event<T>;
          }
        }

        throw new Error(`Event not found: ${event}`);
      },

      call<T>(_ctx: TContext, command: string, args?: any, token?: CancellationToken): Promise<T> {
        const target = handler[command];
        if (typeof target === "function") {
          // 原数组调用保持参数个数；只有明确 envelope 才追加本地取消 token。
          const methodArgs =
            args?.__rpcCancellation === true && Array.isArray(args.args)
              ? [...args.args, token ?? CancellationToken.None]
              : args || [];
          let result = target.apply(handler, methodArgs);
          if (!(result instanceof Promise)) {
            result = Promise.resolve(result);
          }
          return result;
        }
        throw new Error(`Method not found: ${command}`);
      },
    };
  }

  /**
   * 客户端：把一个 IChannel 包装成类型安全的 service 对象
   *
   * 利用 ES6 Proxy 拦截所有属性访问：
   * - 访问 on* → channel.listen(propKey)
   * - 访问其他 → 返回一个函数，调用时变成 channel.call(propKey, args)
   */
  export function toService<T extends object>(
    channel: IChannel,
    options?: { context?: unknown },
  ): T {
    // 原因：React Hook 依赖或跨层传递可能比较 `service.method` 引用；此前每次 `get` 都分配新闭包，
    // 在真实 RPC 代理下会触发 `useEffect` 无限重跑与 React #185，且裸读 `typeof service.onXxx`
    // 会提前调用 `channel.listen` 造成孤儿 handler 泄漏。按属性名缓存无状态包装器与惰性事件封装。
    const cachedMembers = new Map<string, unknown>();

    return new Proxy({} as T, {
      get(target: T, propKey: PropertyKey, receiver: object) {
        // React 开发态、日志工具和浏览器运行时会探测对象的 Symbol / then 等内置属性。
        // 之前这里把所有未知属性都强行当成 RPC 成员处理，读取 Symbol.toStringTag 会直接抛错，
        // 读取 then 还会把普通 service 误判成 thenable，导致远程 workspace 在选目录后重渲染时炸掉。
        // 这类运行时探测属性应该回退到普通对象语义，而不是走 RPC。
        if (typeof propKey === "symbol") {
          return Reflect.get(target as object, propKey, receiver);
        }

        if (typeof propKey === "string") {
          if (propKey === "then") {
            return undefined;
          }

          const cached = cachedMembers.get(propKey);
          if (cached !== undefined) {
            return cached;
          }

          // 动态事件
          if (isDynamicEvent(propKey)) {
            const dynamicEvent = (arg: unknown) => channel.listen(propKey, arg);
            cachedMembers.set(propKey, dynamicEvent);
            return dynamicEvent;
          }

          // 普通事件：保持每次实际订阅各自调用 channel.listen(propKey) 以保留独立重放与释放语义，
          // 同时让属性引用稳定且 `typeof service.onXxx` 不提前建立订阅。
          if (isEvent(propKey)) {
            const lazyEvent = (listener: (e: unknown) => void) => channel.listen(propKey)(listener);
            cachedMembers.set(propKey, lazyEvent);
            return lazyEvent;
          }

          // 方法调用
          const method = async (...args: unknown[]) => {
            // token 走 Channel 原取消控制面，不能把事件函数或 AbortSignal 序列化为普通对象。
            const token = CancellationToken.is(args.at(-1))
              ? (args.pop() as CancellationToken)
              : undefined;
            // 可选：注入 context 作为第一个参数
            const methodArgs = options?.context !== undefined ? [options.context, ...args] : args;
            return channel.call(
              propKey,
              token ? { __rpcCancellation: true, args: methodArgs } : methodArgs,
              token,
            );
          };
          cachedMembers.set(propKey, method);
          return method;
        }

        return Reflect.get(target as object, propKey, receiver);
      },
    });
  }
}

// ============================================================================
// 辅助函数
// ============================================================================

/** 匹配 onXxx 事件命名约定 */
function isEvent(name: string): boolean {
  return (
    name.length >= 3 &&
    name[0] === "o" &&
    name[1] === "n" &&
    name.charCodeAt(2) >= 65 && // A
    name.charCodeAt(2) <= 90
  ); // Z
}

/** 匹配 onDynamicXxx 动态事件命名约定 */
function isDynamicEvent(name: string): boolean {
  return (
    name.length >= 10 &&
    name.startsWith("onDynamic") &&
    name.charCodeAt(9) >= 65 &&
    name.charCodeAt(9) <= 90
  );
}

/**
 * 缓冲事件：确保在订阅之前触发的事件不会丢失。
 * 未订阅时事件存入队列，一有订阅者就 flush。
 */
function bufferEvent<T>(event: Event<T>): Event<T> {
  let buffer: T[] = [];
  let flushing = false;
  let listener: IDisposable | undefined;

  const emitter = new Emitter<T>({
    onWillAddFirstListener: () => {
      listener = event((e) => {
        if (flushing) {
          emitter.fire(e);
        } else {
          buffer.push(e);
        }
      });
    },
    onDidRemoveLastListener: () => {
      listener?.dispose();
      listener = undefined;
      buffer = [];
    },
  });

  // 一旦有订阅者，先 flush 缓冲区
  const originalEvent = emitter.event;
  return (listener_fn) => {
    const disposable = originalEvent(listener_fn);
    if (!flushing) {
      flushing = true;
      for (const item of buffer) {
        emitter.fire(item);
      }
      buffer = [];
    }
    return disposable;
  };
}
