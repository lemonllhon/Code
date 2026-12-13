import type { AuthDriver } from "@lcode/provider-node";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";

const log = createServiceLogger("provider-accounts");

// 根因：PluginWorkerConnection 在强制 worker.terminate() 且子树/网络均已物理回收后仍会抛此固定错误，
// 且 dispose() 永久缓存同一拒绝 Promise；若后台空闲淘汰把它留进 failed，应用退出升级时 Host 重试必败并以 exitCode=1 异常退出。
// 修复依据：仅当全部叶子错误均为“Worker 已完成强制终止”（不含凭据挂起、上传挂起、子树残留或网络释放失败）时视为物理已回收。
function isCompletedForcedWorkerTerminationError(error: unknown): boolean {
  if (error instanceof AggregateError) {
    return (
      error.errors.length > 0 &&
      error.errors.every((entry) => isCompletedForcedWorkerTerminationError(entry))
    );
  }
  return (
    error instanceof Error &&
    error.message === "Provider worker cleanup required forced termination"
  );
}

/** 原账号服务的关闭进度；成功的 driver 不重复关闭，失败的原句柄继续保留。 */
export class ProviderAccountDriverCleanup {
  private readonly completed = new WeakSet<AuthDriver>();
  private readonly pending = new Map<AuthDriver, Promise<void>>();
  private readonly failed = new Map<AuthDriver, unknown>();
  private readonly constructing = new Set<Promise<unknown>>();

  constructDriver<T>(options: {
    create(): Promise<AuthDriver>;
    closed(): boolean;
    validate?(): Promise<boolean>;
    publish(driver: AuthDriver): T;
  }): Promise<T> {
    return this.construct(async () => {
      if (options.closed()) throw new Error("Provider account service closed");
      const driver = await options.create();
      try {
        const valid = options.validate ? await options.validate() : true;
        // 必须先完成异步校验再读 owner 状态，防止跨 await 发布退休后的资源。
        if (options.closed() || !valid) throw new Error("Provider account service closed");
        return options.publish(driver);
      } catch (error) {
        await this.retire(driver);
        throw error;
      }
    });
  }

  construct<T>(operation: () => Promise<T>): Promise<T> {
    const construction = Promise.resolve().then(operation);
    this.constructing.add(construction);
    const settled = () => {
      this.constructing.delete(construction);
    };
    void construction.then(settled, settled);
    return construction;
  }

  retire(driver: AuthDriver): Promise<void> {
    if (this.completed.has(driver)) return Promise.resolve();
    let operation = this.pending.get(driver);
    if (!operation) {
      operation = Promise.resolve()
        .then(() => driver.dispose?.())
        .then(
          () => {
            this.completed.add(driver);
            this.failed.delete(driver);
          },
          (error: unknown) => {
            if (isCompletedForcedWorkerTerminationError(error)) {
              this.completed.add(driver);
              this.failed.delete(driver);
              log.warn(undefined, "Provider driver retired via forced worker termination");
              return;
            }
            this.failed.set(driver, error);
            throw error;
          },
        )
        .finally(() => {
          this.pending.delete(driver);
        });
      this.pending.set(driver, operation);
    }
    return operation;
  }

  retireInBackground(
    driver: AuthDriver,
    operation: "channel-discovery" | "account-change" | "idle-timeout",
  ): Promise<void> {
    // 释放失败保留原句柄给 Host 收尾，业务已提交时不把清理失败改报成操作失败。
    return this.retire(driver).catch(() => {
      log.warn(undefined, "Provider driver retirement failed; retained for Host cleanup", {
        operation,
      });
    });
  }

  async close(drivers: Iterable<AuthDriver>): Promise<void> {
    for (const driver of new Set([...drivers, ...this.failed.keys()]))
      void this.retire(driver).catch(() => {});
    // factory / 凭据读取还在 await 时，driver 尚未进入缓存；不能只等第一次资源快照。
    while (this.constructing.size || this.pending.size)
      await Promise.allSettled([...this.constructing, ...this.pending.values()]);
    const errors = [...this.failed.values()];
    if (errors.length) throw new AggregateError(errors, "Provider account resource cleanup failed");
  }
}
