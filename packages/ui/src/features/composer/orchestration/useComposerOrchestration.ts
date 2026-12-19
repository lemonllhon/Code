import { useCallback, useMemo, useState } from "react";
import type { ModelSelectionView } from "@lcode/services";
import { LCODE_AGENT_PROVIDER, type ModelSelection } from "@lcode/shared";
import {
  taskOrchestrationSchema,
  type OrchestrationTask,
  type TaskOrchestration,
} from "@lcode/shared/lcode-protocol-v4";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useDynamicWorkflowAvailability } from "@/features/workflow/hooks/useDynamicWorkflowAvailability.js";
import { useSubagents } from "@/features/settings/plugins-mcp/hooks/useSubagents.js";
import type { ModelSelectionState } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import {
  buildPlanChoicesFromView,
  findPlanChoice,
  resolvePlanAgentDisplayName,
  type PlanChoice,
} from "@/features/settings/model-plans/planModelHelpers.js";
import {
  acceptDraft,
  buildPlanSummaryText,
  clearDraftPlan,
  createOrchestrationTaskId,
  editTask,
  moveTaskToStage,
  saveDraft,
  scopeKey,
  useOrchestrationDraft,
} from "./orchestrationDraft.js";
import { makeDispatchMentions } from "./dispatchMentions.js";
import { buildOrchestrationPresets, type OrchestrationPreset } from "./orchestrationPresets.js";

export {
  promoteDraft as promoteOrchestrationDraft,
  importOrchestrationDraft,
} from "./orchestrationDraft.js";

export type OrchestrationTaskIssue =
  | "emptyTask"
  | "missingRole"
  | "workflowDisabled"
  | "missingModel"
  | "missingFallback"
  | "missingWorkflowModel";

interface Scope {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  scopeId: string;
  modelSelectionView?: ModelSelectionView | null;
  modelSelectionState: ModelSelectionState;
  modelSelectionReload?: () => void;
}
export type TaskSeed = Pick<OrchestrationTask, "kind" | "role" | "selection" | "workflow">;
interface Editor {
  key: string;
  original: TaskOrchestration;
  item: OrchestrationTask;
  stage: number;
  parallel: boolean;
  entire: boolean;
}

export function useDispatchLabels() {
  const { intl } = useLCodeIntl();
  return useCallback(
    (id: string, values?: Record<string, string | number>) =>
      intl.formatMessage({ id: "chat.orchestration." + id }, values),
    [intl],
  );
}

function optionAvailable(choices: readonly PlanChoice[], selection?: ModelSelection) {
  if (!selection) return true;
  const choice = findPlanChoice([...choices], selection);
  return (
    !!choice &&
    (!selection.options?.reasoningLevel ||
      choice.reasoningLevel.includes(selection.options.reasoningLevel)) &&
    (!selection.options?.speed || choice.speed.includes(selection.options.speed))
  );
}

export function inspectOrchestrationTaskIssue(
  task: OrchestrationTask,
  ctx: { roles: ReadonlyMap<string, string>; workflows: boolean; choices: readonly PlanChoice[] },
): OrchestrationTaskIssue | null {
  if (!task.task.trim()) return "emptyTask";
  if (task.kind === "workflow" && !ctx.workflows) return "workflowDisabled";
  if (task.role && !ctx.roles.has(task.role)) return "missingRole";
  if (!optionAvailable(ctx.choices, task.selection)) return "missingModel";
  if (!optionAvailable(ctx.choices, task.fallback)) return "missingFallback";
  if (
    task.workflow &&
    (!optionAvailable(ctx.choices, task.workflow.selection) ||
      (task.workflow.actors ?? []).some((actor) => !optionAvailable(ctx.choices, actor.selection)))
  ) {
    return "missingWorkflowModel";
  }
  return null;
}

export function useComposerOrchestration(scope: Scope) {
  const { workspacePath, workspaceIdentity, scopeId, modelSelectionView } = scope;
  const key = scopeKey(workspacePath, workspaceIdentity, scopeId);
  const draft = useOrchestrationDraft(key);
  const [editing, setEditing] = useState<Editor | null>(null);
  const { enabled, collapsed, autoExit } = draft;
  const editor = editing?.key === key && enabled ? editing : null;
  const { locale, intl } = useLCodeIntl();
  const t = useDispatchLabels();
  const { enabled: workflows } = useDynamicWorkflowAvailability();
  const catalog = useSubagents(
    enabled ? workspacePath : null,
    LCODE_AGENT_PROVIDER,
    workspaceIdentity,
  );
  const roles = useMemo(() => {
    const result = new Map<string, string>();
    for (const agent of catalog.agents) {
      if (!agent.enabled || (agent.source === "plugin" && agent.id.includes(":alias:"))) continue;
      result.set(agent.name, resolvePlanAgentDisplayName(agent, agent.name, locale));
    }
    return result;
  }, [catalog.agents, locale]);
  const choices = useMemo(
    () =>
      enabled && modelSelectionView
        ? buildPlanChoicesFromView(
            modelSelectionView,
            intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
          )
        : [],
    [enabled, intl, modelSelectionView],
  );
  const plan = enabled ? draft.plan : undefined;
  const tasks = useMemo(() => plan?.stages.flat() ?? [], [plan]);
  // 空正文时使用有序摘要，避免任务开头的斜杠被识别为整轮命令。
  const summary = useMemo(() => (plan ? buildPlanSummaryText(plan) : ""), [plan]);
  const taskIssues = useMemo(() => {
    const map = new Map<string, OrchestrationTaskIssue>();
    for (const item of tasks) {
      const issue = inspectOrchestrationTaskIssue(item, { roles, workflows, choices });
      if (issue) map.set(item.id, issue);
    }
    return map;
  }, [choices, roles, tasks, workflows]);
  const usable = useCallback(
    (task: OrchestrationTask) =>
      inspectOrchestrationTaskIssue(task, { roles, workflows, choices }) === null,
    [roles, workflows, choices],
  );
  const valid = useMemo(
    () => !plan || (taskOrchestrationSchema.safeParse(plan).success && taskIssues.size === 0),
    [plan, taskIssues],
  );
  const change = useCallback(
    (next: TaskOrchestration) => saveDraft(key, { ...draft, plan: next }),
    [draft, key],
  );
  const open = useCallback(
    (
      seed: TaskSeed | OrchestrationTask,
      stage = draft.plan.stages.length,
      parallel = false,
      entire = false,
    ) => {
      if (!("id" in seed) && draft.plan.stages.flat().length >= 24) return;
      const item =
        "id" in seed
          ? seed
          : {
              ...seed,
              task: "",
              id: createOrchestrationTaskId("task"),
            };
      setEditing({ key, original: draft.plan, item, stage, parallel, entire });
    },
    [key, draft.plan],
  );
  const addInlineTask = useCallback(
    (stage = draft.plan.stages.length, parallel = false, seed?: Partial<TaskSeed>) => {
      if (draft.plan.stages.flat().length >= 24) return null;
      const id = createOrchestrationTaskId("task");
      const item: OrchestrationTask = {
        id,
        kind: seed?.kind ?? "agent",
        task: "",
        ...(seed?.role ? { role: seed.role } : {}),
        ...(seed?.selection ? { selection: seed.selection } : {}),
        ...(seed?.workflow ? { workflow: seed.workflow } : {}),
      };
      const next = editTask(draft.plan, item, stage, parallel);
      if (!draft.plan.stages.length) next.mode = "steps";
      saveDraft(key, { ...draft, enabled: true, collapsed: false, plan: next });
      return id;
    },
    [draft, key],
  );
  const updateTaskInline = useCallback(
    (id: string, updater: (current: OrchestrationTask) => OrchestrationTask) => {
      const stages = draft.plan.stages.map((group) =>
        group.map((item) => (item.id === id ? updater(item) : item)),
      );
      const nextMode =
        draft.plan.mode === "workflow" &&
        (stages.length !== 1 || stages[0]?.length !== 1 || stages[0]?.[0]?.kind !== "workflow")
          ? "steps"
          : draft.plan.mode;
      saveDraft(key, { ...draft, plan: { mode: nextMode, stages } });
    },
    [draft, key],
  );
  const moveTaskTo = useCallback(
    (id: string, targetStage: number, placement: "parallel" | "before" | "after" = "parallel") => {
      const next = moveTaskToStage(draft.plan, id, targetStage, placement);
      if (next !== draft.plan) {
        saveDraft(key, { ...draft, plan: next });
      }
    },
    [draft, key],
  );
  const applyPreset = useCallback(
    (preset: OrchestrationPreset) => {
      const next = preset.build();
      setEditing(null);
      saveDraft(key, { ...draft, enabled: true, collapsed: false, plan: next });
    },
    [draft, key],
  );
  const presets = useMemo(
    () => (enabled ? buildOrchestrationPresets({ t, roles, workflows, choices }) : []),
    [choices, enabled, roles, t, workflows],
  );
  const mentions = useMemo(
    () =>
      enabled && tasks.length < 24
        ? makeDispatchMentions(t, open, choices, roles, workflows)
        : undefined,
    [enabled, t, open, choices, roles, workflows, tasks.length],
  );
  function preview(item: OrchestrationTask) {
    if (!editor || editor.original !== plan || !usable(item)) return;
    const next = editTask(editor.original, item, editor.stage, editor.parallel);
    if (editor.entire) next.mode = "workflow";
    else if (!editor.original.stages.length) next.mode = "steps";
    const checked = taskOrchestrationSchema.safeParse(next);
    return checked.success ? checked.data : undefined;
  }
  const toggle = useCallback(() => {
    setEditing(null);
    saveDraft(key, { ...draft, enabled: !enabled, collapsed: false });
  }, [draft, enabled, key]);
  return {
    key,
    scope,
    enabled,
    collapsed,
    autoExit,
    editor,
    workflows,
    plan,
    valid,
    taskIssues,
    summary,
    tasks,
    choices,
    roles,
    presets,
    mentions,
    roleError: catalog.error,
    loadingRoles: catalog.loading,
    refreshRoles: catalog.refresh,
    toggle,
    disable: () => {
      setEditing(null);
      saveDraft(key, { ...draft, enabled: false, collapsed: false });
    },
    clearPlan: () => {
      setEditing(null);
      clearDraftPlan(key);
    },
    setAutoExit: (nextAutoExit: boolean) => saveDraft(key, { ...draft, autoExit: nextAutoExit }),
    collapse: () => saveDraft(key, { ...draft, collapsed: !collapsed }),
    change,
    open,
    addInlineTask,
    updateTaskInline,
    moveTaskTo,
    applyPreset,
    preview,
    close: () => setEditing(null),
    commit: (item: OrchestrationTask) => {
      const next = preview(item);
      if (!next) return;
      saveDraft(key, { enabled: true, collapsed: false, autoExit: draft.autoExit, plan: next });
      setEditing(null);
    },
    accept: () => acceptDraft(key, plan),
  };
}

export type ComposerOrchestration = ReturnType<typeof useComposerOrchestration>;
