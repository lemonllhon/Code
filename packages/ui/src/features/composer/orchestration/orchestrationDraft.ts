import { useEffect, useMemo } from "react";
import {
  type OrchestrationDraft,
  useOrchestrationDraftStore as useDrafts,
  initialDraft as initial,
  restoreDraft as restore,
  persistDraft as store,
} from "../store/orchestrationDraftStore.js";
import {
  taskOrchestrationSchema,
  type OrchestrationTask,
  type TaskOrchestration,
} from "@lcode/shared/lcode-protocol-v4";

export function scopeKey(path: string, identity: string | undefined, scope: string) {
  return JSON.stringify([identity?.trim() || path, scope]);
}

export function createOrchestrationTaskId(prefix = "task"): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
}

export function buildPlanSummaryText(plan: TaskOrchestration): string {
  return plan.stages
    .flat()
    .map((item, index) => `${index + 1}. ${item.task}`)
    .join("\n");
}

export function readDraft(key: string) {
  return useDrafts.getState().byKey[key] ?? restore(key);
}
export function useOrchestrationDraft(key: string) {
  const live = useDrafts((state) => state.byKey[key]);
  const stored = useMemo(() => live ?? restore(key), [live, key]);
  useEffect(() => {
    if (stored !== initial && !useDrafts.getState().byKey[key]) saveDraft(key, stored);
  }, [key, stored]);
  return live ?? stored;
}
export function resetDraft(key: string) {
  store(key);
  useDrafts.setState(({ byKey }) => ({ byKey: { ...byKey, [key]: initial } }));
}
export function saveDraft(key: string, draft: OrchestrationDraft) {
  store(key, draft);
  useDrafts.setState(({ byKey }) => ({ byKey: { ...byKey, [key]: draft } }));
}
export function clearDraftPlan(key: string) {
  const current = readDraft(key);
  saveDraft(key, {
    ...current,
    enabled: true,
    collapsed: false,
    plan: initial.plan,
  });
}
export function importOrchestrationDraft(
  path: string,
  identity: string | undefined,
  scope: string,
  plan: TaskOrchestration,
) {
  const checked = taskOrchestrationSchema.safeParse(plan);
  if (checked.success) {
    const key = scopeKey(path, identity, scope);
    const current = readDraft(key);
    saveDraft(key, {
      enabled: true,
      collapsed: false,
      autoExit: current.autoExit,
      plan: checked.data,
    });
  }
}
export function promoteDraft(
  path: string,
  identity: string | undefined,
  scope: string,
  session: string,
) {
  const from = scopeKey(path, identity, scope);
  const to = scopeKey(path, identity, session);
  if (from === to) return;
  const draft = readDraft(from);
  if (draft === initial) return;
  store(from);
  store(to, draft);
  useDrafts.setState(({ byKey }) => {
    const next = { ...byKey, [to]: draft };
    delete next[from];
    return { byKey: next };
  });
}
export function acceptDraft(key: string, submitted?: TaskOrchestration) {
  if (!submitted?.stages.length) return;
  // 首发 ACK 可能晚于会话提升；仅消费同一份不可变计划，保留等待期间已改写的下一条分工。
  const entries = useDrafts.getState().byKey;
  const target =
    entries[key]?.plan === submitted
      ? key
      : Object.keys(entries).find((k) => entries[k]?.plan === submitted);
  if (target) {
    const draft = entries[target]!;
    const shouldExit = draft.autoExit !== false;
    saveDraft(target, {
      ...draft,
      enabled: shouldExit ? false : draft.enabled,
      collapsed: false,
      plan: initial.plan,
    });
  }
}

function withStages(plan: TaskOrchestration, stages: OrchestrationTask[][]): TaskOrchestration {
  const mode =
    stages.length === 0
      ? "auto"
      : plan.mode === "workflow" &&
          (stages.length !== 1 || stages[0]?.length !== 1 || stages[0]?.[0]?.kind !== "workflow")
        ? "steps"
        : plan.mode;
  return { mode, stages };
}

export function editTask(
  plan: TaskOrchestration,
  item: OrchestrationTask,
  stage: number,
  parallel = false,
) {
  const stages = plan.stages.map((group) => [...group]);
  for (const group of stages) {
    const index = group.findIndex((task) => task.id === item.id);
    if (index >= 0) {
      group[index] = item;
      return withStages(plan, stages);
    }
  }
  if (parallel && stages[stage]) stages[stage]!.push(item);
  else stages.splice(stage, 0, [item]);
  return withStages(plan, stages);
}
export function removeTask(plan: TaskOrchestration, id: string) {
  return withStages(
    plan,
    plan.stages
      .map((group) => group.filter((task) => task.id !== id))
      .filter((group) => group.length),
  );
}
export function moveTask(
  plan: TaskOrchestration,
  id: string,
  direction: "up" | "down" | "join" | "split",
) {
  const index = plan.stages.findIndex((group) => group.some((task) => task.id === id));
  if (index < 0) return plan;
  const stages = plan.stages.map((group) => [...group]);
  const source = stages[index]!;
  const task = source.find((t) => t.id === id)!;
  if (direction === "join") {
    if (index === 0) return plan;
    const previous = stages[index - 1]!;
    if (task.kind === "main" && previous.some((t) => t.kind === "main")) return plan;
    previous.push(task);
    source.splice(source.indexOf(task), 1);
    if (!source.length) stages.splice(index, 1);
  } else if (direction === "split") {
    if (source.length < 2) return plan;
    source.splice(source.indexOf(task), 1);
    stages.splice(index + 1, 0, [task]);
  } else {
    const dest = index + (direction === "up" ? -1 : 1);
    if (!stages[dest]) return plan;
    source.splice(source.indexOf(task), 1);
    if (!source.length) stages.splice(index, 1);
    stages.splice(dest + (source.length && direction === "down" ? 1 : 0), 0, [task]);
  }
  return withStages(plan, stages);
}

/** 拖拽调整：将任务并入目标阶段并行，或作为独立阶段插入目标阶段之前/之后。 */
export function moveTaskToStage(
  plan: TaskOrchestration,
  id: string,
  targetStageIndex: number,
  placement: "parallel" | "before" | "after" = "parallel",
): TaskOrchestration {
  const sourceIndex = plan.stages.findIndex((group) => group.some((task) => task.id === id));
  if (sourceIndex < 0) return plan;
  if (targetStageIndex < 0 || targetStageIndex >= plan.stages.length) return plan;
  if (placement === "parallel" && sourceIndex === targetStageIndex) return plan;

  const stages = plan.stages.map((group) => [...group]);
  const source = stages[sourceIndex]!;
  const taskIndex = source.findIndex((item) => item.id === id);
  if (taskIndex < 0) return plan;
  const task = source[taskIndex]!;

  if (placement === "parallel") {
    const target = stages[targetStageIndex]!;
    if (task.kind === "main" && target.some((item) => item.kind === "main")) return plan;
    target.push(task);
    source.splice(taskIndex, 1);
    if (!source.length) stages.splice(sourceIndex, 1);
    return withStages(plan, stages);
  }

  source.splice(taskIndex, 1);
  const sourceEmptied = source.length === 0;
  if (sourceEmptied) stages.splice(sourceIndex, 1);
  let insertAt = placement === "before" ? targetStageIndex : targetStageIndex + 1;
  if (sourceEmptied && sourceIndex < insertAt) insertAt -= 1;
  insertAt = Math.max(0, Math.min(insertAt, stages.length));
  stages.splice(insertAt, 0, [task]);
  return withStages(plan, stages);
}
