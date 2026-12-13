import { withFileLock } from "@lcode/shared/node";
import { redactTelemetryText } from "@lcode/shared";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";

const log = createServiceLogger("provider-account-refresh");

interface SharedAccountLeaseBatch {
  closedForJoin: boolean;
  pendingMembers: number;
  readonly retained: Set<Promise<unknown>>;
  readonly lockReady: Promise<void>;
  notifyAllMembersDone(): void;
}

/**
 * 原账号锁的物理刷新收尾与同 Host 并发共享租约；不持有业务输入，也不调度新尝试。
 *
 * 根因：此前同账号所有 `driver.fetch()` 与 `quota()` 均逐请求串行争抢独占文件锁，
 * 导致 Lemon Codex 等需在返回流头前执行多步预热/建链的驱动在多会话并发时本地排队数秒。
 * 修复依据：对内部凭据轮换已有单飞保护（`concurrentAccountRequests: true`）的调用，
 * 在同 Host 内共享同一个跨进程文件锁批次（`shared = true`），跨 Host 进程间仍由系统文件锁互斥，
 * 且批次内全部活跃调用与脱离刷新写回（`retained`）均 settle 后才释放系统文件锁；未声明共享的路径维持独占排队。
 */
export class ProviderAccountRefreshOwner {
  private readonly completions = new Map<string, Set<Promise<unknown>>>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly openBatches = new Map<string, SharedAccountLeaseBatch>();
  constructor(private readonly lockPath: string) {}

  retain(connectionId: string, completion: Promise<unknown>): void {
    const retained = this.completions.get(connectionId);
    if (!retained) throw new Error("Credential refresh requires the original account lock");
    retained.add(completion);
    void completion.catch(() => {});
  }

  private async drainRetained(
    connectionId: string,
    retained: Set<Promise<unknown>>,
  ): Promise<void> {
    const settled = new Set<Promise<unknown>>();
    while (retained.size > settled.size) {
      const batch = [...retained].filter((item) => !settled.has(item));
      for (const item of batch) settled.add(item);
      // caller 取消可提前结束业务，但落盘前不能让另一 Host 消费同一旧 token。
      const results = await Promise.allSettled(batch);
      for (const result of results)
        if (result.status === "rejected") {
          const error: unknown = result.reason;
          // caller 已离开时仍保留收尾失败的事实；不输出 grant 或供应商原响应。
          log.warn(undefined, "Credential rotation completion failed", {
            connectionId,
            errorType: error instanceof Error ? error.name : typeof error,
            message: redactTelemetryText(error instanceof Error ? error.message : String(error)),
          });
        }
    }
  }

  private async joinSharedBatch<T>(
    connectionId: string,
    batch: SharedAccountLeaseBatch,
    operation: () => Promise<T>,
  ): Promise<T> {
    batch.pendingMembers++;
    try {
      await batch.lockReady;
      return await operation();
    } finally {
      if (--batch.pendingMembers === 0) {
        batch.closedForJoin = true;
        if (this.openBatches.get(connectionId) === batch) this.openBatches.delete(connectionId);
        batch.notifyAllMembersDone();
      }
    }
  }

  private startSharedBatch<T>(connectionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(connectionId) ?? Promise.resolve();
    let resolveLockReady!: () => void;
    let rejectLockReady!: (reason: unknown) => void;
    const lockReady = new Promise<void>((resolve, reject) => {
      resolveLockReady = resolve;
      rejectLockReady = reject;
    });
    void lockReady.catch(() => {});
    let notifyAllMembersDone!: () => void;
    const allMembersDone = new Promise<void>((resolve) => {
      notifyAllMembersDone = resolve;
    });
    const batch: SharedAccountLeaseBatch = {
      closedForJoin: false,
      pendingMembers: 0,
      retained: new Set<Promise<unknown>>(),
      lockReady,
      notifyAllMembersDone,
    };
    this.openBatches.set(connectionId, batch);
    let releaseTail!: () => void;
    const nextTail = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    this.tails.set(connectionId, nextTail);

    void previous
      .then(() =>
        withFileLock(
          `${this.lockPath}.${connectionId}.request`,
          async () => {
            this.completions.set(connectionId, batch.retained);
            try {
              resolveLockReady();
              await allMembersDone;
            } finally {
              batch.closedForJoin = true;
              if (this.openBatches.get(connectionId) === batch)
                this.openBatches.delete(connectionId);
              await this.drainRetained(connectionId, batch.retained);
              this.completions.delete(connectionId);
            }
          },
          { lockMaxWaitMs: 180_000 },
        ),
      )
      .catch((error: unknown) => {
        batch.closedForJoin = true;
        if (this.openBatches.get(connectionId) === batch) this.openBatches.delete(connectionId);
        rejectLockReady(error);
      })
      .finally(() => {
        if (this.tails.get(connectionId) === nextTail) this.tails.delete(connectionId);
        releaseTail();
      });

    return this.joinSharedBatch(connectionId, batch, operation);
  }

  run<T>(connectionId: string, operation: () => Promise<T>, shared = false): Promise<T> {
    if (shared) {
      const existing = this.openBatches.get(connectionId);
      if (existing && !existing.closedForJoin) {
        return this.joinSharedBatch(connectionId, existing, operation);
      }
      return this.startSharedBatch(connectionId, operation);
    }
    const existing = this.openBatches.get(connectionId);
    if (existing) {
      existing.closedForJoin = true;
      this.openBatches.delete(connectionId);
    }
    const previous = this.tails.get(connectionId) ?? Promise.resolve();
    let releaseTail!: () => void;
    const nextTail = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    this.tails.set(connectionId, nextTail);
    return previous
      .then(() =>
        withFileLock(
          `${this.lockPath}.${connectionId}.request`,
          async () => {
            const retained = new Set<Promise<unknown>>();
            this.completions.set(connectionId, retained);
            try {
              return await operation();
            } finally {
              await this.drainRetained(connectionId, retained);
              this.completions.delete(connectionId);
            }
          },
          { lockMaxWaitMs: 180_000 },
        ),
      )
      .finally(() => {
        if (this.tails.get(connectionId) === nextTail) this.tails.delete(connectionId);
        releaseTail();
      });
  }
}
