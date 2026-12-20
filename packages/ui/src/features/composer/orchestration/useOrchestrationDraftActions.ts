import { useCallback } from "react";
import type { OrchestrationTask, TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import {
  clearDraftPlan,
  createOrchestrationTaskId,
  editTask,
  moveTaskToStage,
  pruneAttachmentScopes,
  readDraft,
  saveDraft,
  setAttachmentScopeShared,
  toggleAttachmentScopeTask,
} from "./orchestrationDraft.js";
import type { OrchestrationPreset } from "./orchestrationPresets.js";
import type { TaskSeed } from "./useComposerOrchestration.js";

/** 将编排草稿的所有写入动作收口为独立 hook，保持单写路径与目标焦点同步。 */
export function useOrchestrationDraftActions(params: {
  key: string;
  liveEditorText: string;
  tasks: readonly OrchestrationTask[];
  editingTarget: "goal" | string;
  clearModalEditor: () => void;
  onTargetSwitch?: (nextTarget: "goal" | string, nextText: string) => void;
}) {
  const { key, liveEditorText, tasks, editingTarget, clearModalEditor, onTargetSwitch } = params;

  const selectTarget = useCallback(
    (nextTarget: "goal" | string, currentTextOverride?: string) => {
      const latest = readDraft(key);
      const currentTarget =
        latest.editingTarget !== "goal" &&
        latest.plan.stages.flat().some((item) => item.id === latest.editingTarget)
          ? latest.editingTarget
          : "goal";
      const currentEditorValue = currentTextOverride ?? liveEditorText;
      const nextGoalText = currentTarget === "goal" ? currentEditorValue : latest.goalText;
      const targetTask =
        nextTarget === "goal"
          ? undefined
          : latest.plan.stages.flat().find((item) => item.id === nextTarget);
      const resolvedTarget: "goal" | string = targetTask ? targetTask.id : "goal";
      const textToLoad = resolvedTarget === "goal" ? nextGoalText : (targetTask?.task ?? "");
      saveDraft(key, { ...latest, goalText: nextGoalText, editingTarget: resolvedTarget });
      onTargetSwitch?.(resolvedTarget, textToLoad);
    },
    [key, liveEditorText, onTargetSwitch],
  );

  const selectNextTarget = useCallback(() => {
    const idx = tasks.findIndex((item) => item.id === editingTarget);
    if (idx >= 0 && idx + 1 < tasks.length) selectTarget(tasks[idx + 1]!.id);
    else selectTarget("goal");
  }, [editingTarget, selectTarget, tasks]);

  const change = useCallback(
    (next: TaskOrchestration) => {
      const latest = readDraft(key);
      const validIds = new Set(next.stages.flat().map((item) => item.id));
      const nextScopes = pruneAttachmentScopes(latest.attachmentScopes, validIds);
      const targetRemoved = latest.editingTarget !== "goal" && !validIds.has(latest.editingTarget);
      saveDraft(key, {
        ...latest,
        plan: next,
        attachmentScopes: nextScopes,
        editingTarget: targetRemoved ? "goal" : latest.editingTarget,
      });
      if (targetRemoved) onTargetSwitch?.("goal", latest.goalText);
    },
    [key, onTargetSwitch],
  );

  const addInlineTask = useCallback(
    (stage?: number, parallel = false, seed?: Partial<TaskSeed>) => {
      const latest = readDraft(key);
      if (latest.plan.stages.flat().length >= 24) return null;
      const id = createOrchestrationTaskId("task");
      const item: OrchestrationTask = {
        id,
        kind: seed?.kind ?? "agent",
        task: "",
        ...(seed?.role ? { role: seed.role } : {}),
        ...(seed?.selection ? { selection: seed.selection } : {}),
        ...(seed?.workflow ? { workflow: seed.workflow } : {}),
      };
      const targetStage = stage ?? latest.plan.stages.length;
      const next = editTask(latest.plan, item, targetStage, parallel);
      if (!latest.plan.stages.length) next.mode = "steps";
      const nextGoalText = latest.editingTarget === "goal" ? liveEditorText : latest.goalText;
      saveDraft(key, {
        ...latest,
        enabled: true,
        collapsed: false,
        goalText: nextGoalText,
        editingTarget: id,
        plan: next,
      });
      onTargetSwitch?.(id, "");
      return id;
    },
    [key, liveEditorText, onTargetSwitch],
  );

  const updateTaskInline = useCallback(
    (id: string, updater: (current: OrchestrationTask) => OrchestrationTask) => {
      const latest = readDraft(key);
      const stages = latest.plan.stages.map((group) =>
        group.map((item) => (item.id === id ? updater(item) : item)),
      );
      const nextMode =
        latest.plan.mode === "workflow" &&
        (stages.length !== 1 || stages[0]?.length !== 1 || stages[0]?.[0]?.kind !== "workflow")
          ? "steps"
          : latest.plan.mode;
      saveDraft(key, { ...latest, plan: { mode: nextMode, stages } });
    },
    [key],
  );

  const moveTaskTo = useCallback(
    (id: string, targetStage: number, placement: "parallel" | "before" | "after" = "parallel") => {
      const latest = readDraft(key);
      const next = moveTaskToStage(latest.plan, id, targetStage, placement);
      if (next !== latest.plan) saveDraft(key, { ...latest, plan: next });
    },
    [key],
  );

  const applyPreset = useCallback(
    (preset: OrchestrationPreset) => {
      const latest = readDraft(key);
      const next = preset.build();
      clearModalEditor();
      const nextGoalText = latest.editingTarget === "goal" ? liveEditorText : latest.goalText;
      saveDraft(key, {
        ...latest,
        enabled: true,
        collapsed: false,
        goalText: nextGoalText,
        editingTarget: "goal",
        attachmentScopes: {},
        plan: next,
      });
      if (latest.editingTarget !== "goal") onTargetSwitch?.("goal", nextGoalText);
    },
    [clearModalEditor, key, liveEditorText, onTargetSwitch],
  );

  const toggleAttachmentTask = useCallback(
    (attachmentId: string, taskId: string) => {
      const latest = readDraft(key);
      saveDraft(key, {
        ...latest,
        attachmentScopes: toggleAttachmentScopeTask(latest.attachmentScopes, attachmentId, taskId),
      });
    },
    [key],
  );

  const setAttachmentShared = useCallback(
    (attachmentId: string) => {
      const latest = readDraft(key);
      saveDraft(key, {
        ...latest,
        attachmentScopes: setAttachmentScopeShared(latest.attachmentScopes, attachmentId),
      });
    },
    [key],
  );

  const bindAttachmentToActiveTarget = useCallback(
    (attachmentId: string) => {
      const latest = readDraft(key);
      if (!latest.enabled || latest.editingTarget === "goal") return;
      if (!latest.plan.stages.flat().some((item) => item.id === latest.editingTarget)) return;
      saveDraft(key, {
        ...latest,
        attachmentScopes: { ...latest.attachmentScopes, [attachmentId]: [latest.editingTarget] },
      });
    },
    [key],
  );

  const pruneAttachments = useCallback(
    (validAttachmentIds: readonly string[]) => {
      const latest = readDraft(key);
      const validTaskIds = new Set(latest.plan.stages.flat().map((item) => item.id));
      const nextScopes = pruneAttachmentScopes(
        latest.attachmentScopes,
        validTaskIds,
        new Set(validAttachmentIds),
      );
      if (nextScopes !== latest.attachmentScopes) {
        saveDraft(key, { ...latest, attachmentScopes: nextScopes });
      }
    },
    [key],
  );

  const toggle = useCallback(() => {
    const latest = readDraft(key);
    const nextEnabled = !latest.enabled;
    clearModalEditor();
    const restoringGoal = !nextEnabled && latest.editingTarget !== "goal";
    saveDraft(key, {
      ...latest,
      enabled: nextEnabled,
      collapsed: false,
      editingTarget: nextEnabled ? latest.editingTarget : "goal",
    });
    if (restoringGoal) onTargetSwitch?.("goal", latest.goalText);
  }, [clearModalEditor, key, onTargetSwitch]);

  const disable = useCallback(() => {
    const latest = readDraft(key);
    clearModalEditor();
    const restoringGoal = latest.editingTarget !== "goal";
    saveDraft(key, { ...latest, enabled: false, collapsed: false, editingTarget: "goal" });
    if (restoringGoal) onTargetSwitch?.("goal", latest.goalText);
  }, [clearModalEditor, key, onTargetSwitch]);

  const clearPlan = useCallback(() => {
    const latest = readDraft(key);
    clearModalEditor();
    const restoringGoal = latest.editingTarget !== "goal";
    clearDraftPlan(key);
    if (restoringGoal) onTargetSwitch?.("goal", latest.goalText);
  }, [clearModalEditor, key, onTargetSwitch]);

  const setAutoExit = useCallback(
    (nextAutoExit: boolean) => saveDraft(key, { ...readDraft(key), autoExit: nextAutoExit }),
    [key],
  );

  const collapse = useCallback(() => {
    const latest = readDraft(key);
    saveDraft(key, { ...latest, collapsed: !latest.collapsed });
  }, [key]);

  return {
    selectTarget,
    selectNextTarget,
    change,
    addInlineTask,
    updateTaskInline,
    moveTaskTo,
    applyPreset,
    toggleAttachmentTask,
    setAttachmentShared,
    bindAttachmentToActiveTarget,
    pruneAttachments,
    toggle,
    disable,
    clearPlan,
    setAutoExit,
    collapse,
  };
}
