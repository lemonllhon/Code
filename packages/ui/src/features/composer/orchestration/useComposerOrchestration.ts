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
  saveDraft,
  scopeKey,
  useOrchestrationDraft,
  editTask,
} from "./orchestrationDraft.js";
import { makeDispatchMentions } from "./dispatchMentions.js";

export {
  promoteDraft as promoteOrchestrationDraft,
  importOrchestrationDraft,
} from "./orchestrationDraft.js";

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

function optionAvailable(choices: PlanChoice[], selection?: ModelSelection) {
  if (!selection) return true;
  const choice = findPlanChoice(choices, selection);
  return (
    !!choice &&
    (!selection.options?.reasoningLevel ||
      choice.reasoningLevel.includes(selection.options.reasoningLevel)) &&
    (!selection.options?.speed || choice.speed.includes(selection.options.speed))
  );
}

export function useComposerOrchestration(scope: Scope) {
  const { workspacePath, workspaceIdentity, scopeId, modelSelectionView } = scope;
  const key = scopeKey(workspacePath, workspaceIdentity, scopeId);
  const draft = useOrchestrationDraft(key);
  const [editing, setEditing] = useState<Editor | null>(null);
  const { enabled, collapsed } = draft;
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
  const summary = tasks.map((item, index) => index + 1 + ". " + item.task).join("\n");
  const usable = useCallback(
    (task: OrchestrationTask) => {
      const flow = task.workflow;
      return (
        (!task.role || roles.has(task.role)) &&
        (task.kind !== "workflow" || workflows) &&
        [
          task.selection,
          task.fallback,
          flow?.selection,
          ...(flow?.actors ?? []).map((a) => a.selection),
        ].every((s) => optionAvailable(choices, s))
      );
    },
    [roles, workflows, choices],
  );
  const valid = useMemo(
    () => !plan || (taskOrchestrationSchema.safeParse(plan).success && tasks.every(usable)),
    [plan, tasks, usable],
  );
  const change = (next: TaskOrchestration) => saveDraft(key, { ...draft, plan: next });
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
              id:
                globalThis.crypto?.randomUUID?.() ??
                "task-" + Date.now() + "-" + Math.random().toString(36).slice(2),
            };
      setEditing({ key, original: draft.plan, item, stage, parallel, entire });
    },
    [key, draft.plan],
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
  return {
    key,
    scope,
    enabled,
    collapsed,
    editor,
    workflows,
    plan,
    valid,
    summary,
    tasks,
    choices,
    roles,
    mentions,
    roleError: catalog.error,
    loadingRoles: catalog.loading,
    refreshRoles: catalog.refresh,
    toggle: () => {
      setEditing(null);
      saveDraft(key, { ...draft, enabled: !enabled, collapsed: false });
    },
    collapse: () => saveDraft(key, { ...draft, collapsed: !collapsed }),
    change,
    open,
    preview,
    close: () => setEditing(null),
    commit: (item: OrchestrationTask) => {
      const next = preview(item);
      if (!next) return;
      saveDraft(key, { enabled: true, collapsed: false, plan: next });
      setEditing(null);
    },
    accept: () => acceptDraft(key, plan),
  };
}

export type ComposerOrchestration = ReturnType<typeof useComposerOrchestration>;
