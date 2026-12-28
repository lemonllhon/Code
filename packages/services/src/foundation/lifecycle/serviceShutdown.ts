import type { ServiceCollection } from "#src/di/collection.js";
import { disposeResourceSteps } from "./serviceResourceLifecycle.js";

type Steps = Parameters<typeof disposeResourceSteps>[0];
type Owner = { disposeAndWait(): Promise<void> };

const serviceDisposals = new WeakMap<
  ServiceCollection,
  { closing: Promise<void>; shutdown: ServiceShutdown }
>();

export function getPendingServiceDisposals(services: ServiceCollection) {
  return serviceDisposals.get(services)?.shutdown.pending() ?? [];
}

export function runServiceShutdown(
  services: ServiceCollection,
  close: (shutdown: ServiceShutdown) => Promise<void>,
): Promise<void> {
  const existing = serviceDisposals.get(services);
  if (existing) return existing.closing;
  const shutdown = new ServiceShutdown();
  const { promise: closing, resolve, reject } = Promise.withResolvers<void>();
  // 订阅释放可能同步重入。先登记同一个关闭结果，再调用任何 owner，避免重复释放。
  serviceDisposals.set(services, { closing, shutdown });
  try {
    resolve(close(shutdown));
  } catch (error) {
    reject(error);
  }
  return closing;
}

/** 一次等待式关闭只记录代码内定义的步骤名，不采集资源、路径或请求内容。 */
export class ServiceShutdown {
  readonly #started = new Map<string, number>();

  pending(): Array<{ name: string; elapsedMs: number }> {
    const now = Date.now();
    return Array.from(this.#started, ([name, start]) => ({
      name,
      elapsedMs: Math.max(0, now - start),
    }));
  }

  owner(name: string, owner?: Owner): Owner | undefined {
    return owner && { disposeAndWait: () => this.#run(name, () => owner.disposeAndWait()) };
  }

  async #run(name: string, close: () => unknown): Promise<void> {
    this.#started.set(name, Date.now());
    try {
      await close();
    } finally {
      this.#started.delete(name);
    }
  }

  #tracked(steps: Steps): Steps {
    return steps.map(({ name, run }) => ({ name, run: () => this.#run(name, run) }));
  }

  disposeLocal(options: {
    consumers: Steps;
    stopHelper: () => Promise<void> | undefined;
    storage: Steps;
    release: () => void;
  }): Promise<void> {
    return disposeResourceSteps([
      ...this.#tracked(options.consumers),
      {
        name: "local-owners",
        run: async () => {
          // 助手的退出确认可能长于 Host 的清理预算。Agent 等消费者结算后，助手与
          // 运行环境、SQLite 互不依赖，必须各自启动并保留两路失败，不能互相阻塞。
          const results = await Promise.allSettled([
            disposeResourceSteps(
              this.#tracked([{ name: "computer-use-helper", run: options.stopHelper }]),
            ),
            disposeResourceSteps(this.#tracked(options.storage)),
          ]);
          const errors = results.flatMap((result) => {
            if (result.status === "fulfilled") return [];
            const failure: unknown = result.reason;
            return failure instanceof AggregateError ? failure.errors : [failure];
          });
          if (errors.length) throw new AggregateError(errors, "Local owner cleanup failed");
        },
      },
      { name: "release-registrations", run: options.release },
    ]);
  }
}
