import {
  RoutingError,
  type RoutingFinish,
  type RoutingWindow,
  type SharedQuotaCoordinator,
  type SharedQuotaFeedback,
} from "@lcode/provider";
import type { ApiKeyLease } from "./api-key-lease.js";
import { apiKeyHttpFeedback } from "./api-key-quota-exhaustion.js";

const MAX_IO_ATTEMPTS = 3,
  MAX_FAILED_LEASES = 256,
  MAX_LEASE_OPERATIONS = 64;
/** 原租约内有界串行反馈；共享余额与恢复许可唯一归 coordinator，不重试 dispatch/HTTP。 */
export class ApiKeySharedQuotaClient {
  private readonly pending = new Set<Promise<void>>();
  private readonly quotaWrites = new Map<string, Promise<void>>();
  private readonly failed = new Map<
    string,
    {
      error: unknown;
      retry: () => Promise<void>;
      providerId: string;
      poolId: string;
      leaseId: string;
    }
  >();
  private overflow?: RoutingError;
  constructor(readonly coordinator: SharedQuotaCoordinator) {}
  observePrivateQuota(
    providerId: string,
    poolId: string,
    keyId: string,
    windows?: readonly RoutingWindow[],
  ): void {
    if (!windows?.length || !this.coordinator.observePrivateQuota) return;
    // 零余额会让本地调度直接拒绝下一次预留。必须把这次耗尽观测按顺序交给文件 owner。
    const identity = JSON.stringify([providerId, poolId, keyId]);
    const before = this.quotaWrites.get(identity);
    const write = (before?.catch(() => {}) ?? Promise.resolve()).then(() =>
      this.coordinator.observePrivateQuota!(providerId, poolId, keyId, windows),
    );
    this.quotaWrites.set(identity, write);
    void write.then(
      () => {
        if (this.quotaWrites.get(identity) === write) this.quotaWrites.delete(identity);
      },
      () => {
        /* 由 prepare 或 drain 向调用者报告写入失败。 */
      },
    );
  }
  async prepare(
    providerId: string,
    lease: ApiKeyLease,
    signal?: AbortSignal,
  ): Promise<ApiKeyLease> {
    const input = lease.sharedQuotaInput;
    if (!input) return lease;
    const quotaWrite = this.quotaWrites.get(
      JSON.stringify([providerId, input.poolId, input.keyId]),
    );
    if (quotaWrite) await quotaWrite;
    const privateQuota = () =>
      lease.privateQuotaWindows?.() ?? {
        keyWindows: input.keyWindows,
        modelWindows: input.modelWindows,
      };
    const handle = await this.coordinator.reserve({ ...input, providerId });
    if (signal?.aborted) {
      await this.coordinator.cancel(handle);
      signal.throwIfAborted();
    }
    const identity = JSON.stringify([handle.poolKey, handle.leaseId]);
    let requested = false,
      dispatched = false,
      released = false,
      outcomeReported = false,
      observedScope: SharedQuotaFeedback["rateLimitScope"],
      failure: unknown;
    const operations: Array<() => Promise<void>> = [];
    let tail = Promise.resolve();
    const pump = () => {
      tail = tail.then(async () => {
        while (operations.length) {
          let error: unknown;
          for (let attempt = 0; attempt < MAX_IO_ATTEMPTS; attempt++) {
            try {
              await operations[0]!();
              error = undefined;
              break;
            } catch (cause) {
              error = cause;
              if (!(cause instanceof RoutingError) || cause.code !== "quota-owner-unavailable")
                break;
            }
          }
          if (error) {
            failure = error;
            if (this.failed.has(identity) || this.failed.size < MAX_FAILED_LEASES)
              this.failed.set(identity, {
                error,
                retry: flush,
                providerId,
                poolId: input.poolId,
                leaseId: handle.leaseId,
              });
            else this.overflow = new RoutingError("quota-owner-capacity", { phase: "feedback" });
            return;
          }
          operations.shift();
        }
        failure = undefined;
        this.failed.delete(identity);
      });
      const task = tail;
      this.pending.add(task);
      void task.finally(() => this.pending.delete(task));
    };
    const flush = async () => {
      await tail;
      if (operations.length) {
        pump();
        await tail;
      }
      if (failure) throw failure;
    };
    const enqueue = (operation: () => Promise<void>) => {
      if (operations.length >= MAX_LEASE_OPERATIONS)
        throw new RoutingError("quota-owner-capacity", { phase: "feedback" });
      operations.push(operation);
      pump();
    };
    return {
      ...lease,
      // 必须透传动态 getter：对象展开会在 prepare 时固化 canRotate=false，导致共享模式下 401/403/402/单 Key 429 无法切换下一把 Key。
      get canRotate() {
        return lease.canRotate;
      },
      admit: async () => {
        if (requested) return false;
        requested = true;
        await flush();
        try {
          dispatched = await this.coordinator.dispatch(handle);
        } catch (error) {
          // 文件提交可能已完成但回执丢失；不能再次 dispatch，更不能把未知派发当网络/TLS 重试。
          if (error instanceof RoutingError && error.code === "quota-owner-unavailable")
            throw new RoutingError("dispatch-uncertain", {
              cause: error,
              scope: "pool",
              phase: "dispatch",
              dispatch: "uncertain",
            });
          throw error;
        }
        return dispatched;
      },
      rollbackDispatch: () => this.coordinator.rollbackDispatch(handle),
      observe: (status, headers, options) => {
        lease.observe(status, headers, options);
        // 入队时冻结事实；不能等 IO 执行时再读取已切换 pool 的新投影。
        if (headers) {
          const windows = (lease.sharedQuotaWindows?.() ?? input.windows).map((window) => ({
            ...window,
          }));
          enqueue(() =>
            this.coordinator.observe(
              providerId,
              input.poolId,
              windows,
              undefined,
              input.request.createdAt,
            ),
          );
          if (status >= 400 || options?.quotaExhausted === true) {
            const explicitPool = input.explicitPool ?? !input.poolId.startsWith("key:");
            const feedback = apiKeyHttpFeedback(status, headers, options, explicitPool);
            // Runner 重复上报错误时可能丢失原始头，必须保留已知范围，尤其是仅影响本次请求的 429。
            observedScope ??= feedback.rateLimitScope;
            feedback.rateLimitScope = observedScope;
            Object.assign(feedback, privateQuota());
            // 响应头不代表物理与逻辑终态。提前结束可能导致长流的归一回执找不到原租约。
            feedback.outcome = "unknown";
            enqueue(() => this.coordinator.usage(handle, {}, undefined, feedback));
          }
        }
      },
      end: (success) => {
        lease.end?.(success);
        // 长流超过票据 TTL 后，物理结束若同时确认取消，gate 会在下一笔归一反馈前
        // 回收原句柄并报 owner-stale，连带阻塞 App 关闭和冷恢复。这里只确认物理结束；
        // 归一取消仍由 observeUsage 或 release 的原补偿路径提交，保留双终态边界。
        if (dispatched) enqueue(() => this.coordinator.finish(handle, "unknown"));
      },
      observeUsage: (usage: RoutingFinish) => {
        if (usage.outcome && usage.outcome !== "unknown") outcomeReported = true;
        lease.observeUsage?.(usage);
        const actual = { ...usage.actualDemands },
          tokens = usage.tokens ? { ...usage.tokens } : undefined;
        const feedback = {
          outcome: usage.outcome,
          statusCode: usage.statusCode,
          retryAfterMs: usage.retryAfterMs,
          rateLimitScope: observedScope ?? usage.rateLimitScope,
          ...privateQuota(),
        };
        enqueue(() => this.coordinator.usage(handle, actual, tokens, feedback));
      },
      release: () => {
        // Runner 在退避前归还一次，finally 仍会 flush 后到的 transport end。
        // 归还只入队一次，避免下次 flush 向已经退休的未派发票据提交第二笔 cancel。
        if (released) return;
        released = true;
        lease.release();
        // consumer 提前结束可能不经过 Runner 的 catch；补取消结果，但物理结束仍由 transport 证明。
        if (dispatched && !outcomeReported) {
          outcomeReported = true;
          enqueue(() => this.coordinator.usage(handle, {}, undefined, { outcome: "cancelled" }));
        }
        if (!dispatched) enqueue(() => this.coordinator.cancel(handle));
      },
      flushRouting: flush,
    };
  }
  diagnostics(providerId?: string) {
    const failed = [...this.failed.values()].filter(
      (item) => !providerId || item.providerId === providerId,
    );
    return {
      pendingScope: "execution" as const,
      pendingOperations: this.pending.size + this.quotaWrites.size,
      failedLeases: failed.length,
      overflowed: Boolean(this.overflow),
      failures: failed.map((item) => ({
        providerId: item.providerId,
        poolId: item.poolId,
        leaseId: item.leaseId,
        code: item.error instanceof RoutingError ? item.error.code : "quota-owner-unavailable",
        phase: "feedback" as const,
      })),
    };
  }
  async drain(): Promise<void> {
    await Promise.all(this.quotaWrites.values());
    while (this.pending.size) await Promise.all(this.pending);
    // retry 会修改失败目录，先冻结本轮范围，避免 close 把后来加入的错误也无限纳入。
    const failures = Array.from(this.failed.values());
    for (const item of failures) {
      try {
        await item.retry();
      } catch {
        /* 原失败仍由同租约持有，下面向真正的 close owner 报告。 */
      }
    }
    if (this.failed.size) throw this.failed.values().next().value!.error;
    if (this.overflow) throw this.overflow;
  }
}
