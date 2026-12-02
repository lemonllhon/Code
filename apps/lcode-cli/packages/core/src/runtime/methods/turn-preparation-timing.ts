import { beginLocalTurnPreparation } from "@lcode/contracts";

type PreparationStage = "compaction" | "project_memory" | "session_history" | "git_context" | "mcp";

export type TurnPreparationStageEntry = readonly [PreparationStage, () => Promise<unknown>];
export type TurnPreparationStep =
  | TurnPreparationStageEntry
  | { readonly parallel: ReadonlyArray<TurnPreparationStageEntry> };

export interface TurnPreparationSummary {
  durationMs: number;
  status: "completed" | "failed" | "cancelled";
  stages: Partial<Record<PreparationStage, number>>;
}

/** 按声明顺序执行准备步骤；显式 parallel 组内并发执行独立只读阶段并保留各自的计时与诊断。 */
export async function runTimedTurnPreparation(options: {
  steps: ReadonlyArray<TurnPreparationStep>;
  ensureActive: () => void;
  signal: AbortSignal;
  onSlow?: (summary: TurnPreparationSummary) => void;
  now?: () => number;
  traceContext?: { queryId?: string; sessionId?: string; turnId?: string };
}): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const startedAt = now();
  const stages: TurnPreparationSummary["stages"] = {};
  let completed = false;
  const runStage = async ([stage, run]: TurnPreparationStageEntry): Promise<void> => {
    const stageStartedAt = now();
    const detail =
      stage === "project_memory" || stage === "session_history" || stage === "git_context"
        ? stage
        : undefined;
    const category = stage === "compaction" || stage === "mcp" ? stage : "context";
    const finish = options.traceContext
      ? beginLocalTurnPreparation(options.traceContext, category, detail)
      : undefined;
    let outcome: "completed" | "failed" | "cancelled" = "completed";
    try {
      await run();
    } catch (error) {
      outcome = options.signal.aborted ? "cancelled" : "failed";
      throw error;
    } finally {
      finish?.(options.signal.aborted ? "cancelled" : outcome);
      stages[stage] = Math.max(0, Math.round(now() - stageStartedAt));
    }
  };
  try {
    for (const step of options.steps) {
      options.ensureActive();
      if (Array.isArray(step)) {
        await runStage(step as TurnPreparationStageEntry);
      } else {
        const group = (step as { readonly parallel: ReadonlyArray<TurnPreparationStageEntry> })
          .parallel;
        const results = await Promise.allSettled(group.map((entry) => runStage(entry)));
        for (const result of results) {
          if (result.status === "rejected") throw result.reason;
        }
      }
      options.ensureActive();
    }
    completed = true;
  } finally {
    const durationMs = Math.max(0, Math.round(now() - startedAt));
    if (durationMs >= 1000 && options.onSlow) {
      try {
        options.onSlow({
          durationMs,
          stages,
          status: completed ? "completed" : options.signal.aborted ? "cancelled" : "failed",
        });
      } catch {
        // 诊断失败不能覆盖原请求或取消结果；摘要仅含数字耗时与固定状态。
      }
    }
  }
}
