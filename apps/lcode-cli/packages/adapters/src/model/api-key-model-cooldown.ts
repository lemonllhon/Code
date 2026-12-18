/**
 * 简单 API Key 池（无完整 routing permit 时）的单模型限流隔离表：
 * 当上游显式声明 `x-lcode-rate-limit-scope: model` 时，仅记录 `(keyId, modelKey)` 冷却截止时间，
 * 防止单个高热模型触发 429 后污染供应商全局 `RateLimitWindow` 并连坐同供应商其它健康模型。
 */
export class ApiKeyModelCooldownMap {
  private readonly deadlines = new Map<string, number>();

  private keyOf(keyId: string, modelKey: string): string {
    return `${keyId}\0${modelKey.trim().toLowerCase()}`;
  }

  extend(keyId: string, modelKey: string, untilMs: number): void {
    const k = this.keyOf(keyId, modelKey);
    const prev = this.deadlines.get(k) ?? 0;
    if (untilMs > prev) this.deadlines.set(k, untilMs);
  }

  remainingMs(keyId: string, modelKey: string, now: number): number {
    const k = this.keyOf(keyId, modelKey);
    const until = this.deadlines.get(k);
    if (until === undefined) return 0;
    if (until <= now) {
      this.deadlines.delete(k);
      return 0;
    }
    return until - now;
  }

  minRemainingMs(keyIds: readonly string[], modelKey: string | undefined, now: number): number {
    if (!modelKey || keyIds.length === 0) return 0;
    let minWait = Number.POSITIVE_INFINITY;
    for (const id of keyIds) {
      const wait = this.remainingMs(id, modelKey, now);
      if (wait === 0) return 0;
      if (wait < minWait) minWait = wait;
    }
    return Number.isFinite(minWait) ? minWait : 0;
  }

  clear(): void {
    this.deadlines.clear();
  }
}
