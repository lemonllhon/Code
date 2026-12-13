import { terminateNodeProcessTree } from "../../process-tree.js";

/** 账本归父 transport；worker 崩溃后仍有能力回收本账号实际创建的活动子树。 */
export class PluginChildOwner {
  private readonly active = new Set<number>();
  private readonly ending = new Map<number, Promise<void>>();
  private closed = false;
  constructor(private readonly terminate = terminateNodeProcessTree) {}
  started(pid: number): void {
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid)
      throw new Error("Invalid plugin child process");
    this.active.add(pid);
    if (this.closed) this.end(pid);
  }
  exited(pid: number): void {
    this.active.delete(pid);
  }
  async stop(pid: number): Promise<void> {
    // 仅回收本账号实际登记的子树；不能先杀根再让父 owner 丢失 Windows 的后代关系。
    if (!this.active.has(pid)) return;
    this.end(pid);
    await this.ending.get(pid);
  }
  private end(pid: number): void {
    if (this.ending.has(pid)) return;
    const result = this.terminate(pid);
    this.ending.set(pid, result);
    // 同一 Promise 留在账本，关闭时报告真实失败；避免 exit 回调产生 unhandled rejection。
    void result.catch(() => {});
  }
  get hasActive(): boolean {
    return this.active.size > 0 || this.ending.size > 0;
  }
  async closeWithinDeadline(
    deadlineAt?: number,
  ): Promise<{ closing: Promise<void>; settled: boolean }> {
    const closing = this.close();
    void closing.catch(() => {});
    if (!this.hasActive) return { closing, settled: true };
    if (deadlineAt === undefined || !Number.isFinite(deadlineAt)) {
      await Promise.allSettled([closing]);
      return { closing, settled: true };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const settled = await Promise.race([
        Promise.allSettled([closing]).then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), Math.max(0, deadlineAt - Date.now()));
        }),
      ]);
      return { closing, settled };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const pid of this.active) this.end(pid);
    const results = await Promise.allSettled(this.ending.values());
    const failures = results.filter((r) => r.status === "rejected").map((r) => r.reason);
    if (failures.length)
      throw new AggregateError(failures, "Provider child process cleanup failed");
  }
}
