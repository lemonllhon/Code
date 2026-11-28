import type { EngineState } from "./engine-state.js";
import type { AskStats, InstanceRef } from "./types.js";

/** 实际用量归 run，重复的同一尝试轮次回执只入账一次。 */
export class RunUsage {
  spentTokens = 0;
  private readonly lastTurn = new Map<string, number>();

  add(instance: InstanceRef, stats: AskStats, generation?: number): boolean {
    if (generation !== undefined) {
      const key = JSON.stringify([instance.siteId, instance.ordinal, instance.attempt ?? 1]);
      if ((this.lastTurn.get(key) ?? -1) >= generation) return false;
      this.lastTurn.set(key, generation);
    }
    this.spentTokens += stats.tokens;
    return true;
  }
  publish(state: Pick<EngineState, "journal" | "runId" | "record" | "isRunSettled">): void {
    // 提交后的迟到用量仍需落盘；run-settled 保持为最后一个可观察事件。
    const spentTokens = this.spentTokens;
    state.journal.updateRunUsage(state.runId, spentTokens);
    if (!state.isRunSettled()) state.record({ type: "usage-updated", spentTokens });
  }
}
