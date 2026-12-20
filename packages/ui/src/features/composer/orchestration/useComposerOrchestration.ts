import { useCallback, useMemo, useState } from "react";
import type { ModelSelectionView } from "@lcode/services";
import { LCODE_AGENT_PROVIDER } from "@lcode/shared";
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
  formatPlanSelectionDisplay,
  resolvePlanAgentDisplayName,
} from "@/features/settings/model-plans/planModelHelpers.js";
import {
  acceptDraft,
  buildPlanSummaryText,
  createOrchestrationTaskId,
  editTask,
  readDraft,
  resolveOrchestrationForSubmission,
  saveDraft,
  scopeKey,
  useOrchestrationDraft,
  type OrchestrationAttachmentMeta,
} from "./orchestrationDraft.js";
import {
  inspectOrchestrationTaskIssue,
  type OrchestrationTaskIssue,
} from "./orchestrationValidation.js";
import { makeDispatchMentions } from "./dispatchMentions.js";
import { buildOrchestrationPresets } from "./orchestrationPresets.js";
import { useOrchestrationDraftActions } from "./useOrchestrationDraftActions.js";

export {
  promoteDraft as promoteOrchestrationDraft,
  importOrchestrationDraft,
  type OrchestrationAttachmentMeta,
} from "./orchestrationDraft.js";
export {
  inspectOrchestrationTaskIssue,
  type OrchestrationTaskIssue,
} from "./orchestrationValidation.js";

interface Scope {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  scopeId: string;
  modelSelectionView?: ModelSelectionView | null;
  modelSelectionState: ModelSelectionState;
  modelSelectionReload?: () => void;
  liveEditorText?: string;
  attachments?: readonly OrchestrationAttachmentMeta[];
  onTargetSwitch?: (nextTarget: "goal" | string, nextText: string) => void;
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

export function useComposerOrchestration(scope: Scope) {
  const {
    workspacePath,
    workspaceIdentity,
    scopeId,
    modelSelectionView,
    liveEditorText = "",
    attachments = [],
    onTargetSwitch,
  } = scope;
  const key = scopeKey(workspacePath, workspaceIdentity, scopeId);
  const draft = useOrchestrationDraft(key);
  const [editing, setEditing] = useState<Editor | null>(null);
  const clearModalEditor = useCallback(() => setEditing(null), []);
  const { enabled, collapsed, autoExit, attachmentScopes } = draft;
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
  const editingTarget = useMemo<"goal" | string>(() => {
    if (!enabled || draft.editingTarget === "goal") return "goal";
    return tasks.some((item) => item.id === draft.editingTarget) ? draft.editingTarget : "goal";
  }, [draft.editingTarget, enabled, tasks]);
  const goalText = enabled && editingTarget !== "goal" ? draft.goalText : liveEditorText;

  const executorLabelOf = useCallback(
    (item: OrchestrationTask): string => {
      if (item.kind === "main") return t("main");
      if (item.kind === "workflow") return item.workflow?.name ?? t("workflow");
      if (item.role) return roles.get(item.role) ?? item.role;
      return t("autoRole");
    },
    [roles, t],
  );

  const activeTargetInfo = useMemo(() => {
    if (!enabled || !plan || editingTarget === "goal") return null;
    for (let stageIndex = 0; stageIndex < plan.stages.length; stageIndex += 1) {
      const task = plan.stages[stageIndex]?.find((item) => item.id === editingTarget);
      if (task) {
        const modelLabel =
          task.kind === "agent" && task.selection
            ? formatPlanSelectionDisplay(task.selection, choices, intl).summary
            : task.kind === "main"
              ? t("main")
              : t("rolePlan");
        return { stageIndex, task, executorLabel: executorLabelOf(task), modelLabel };
      }
    }
    return null;
  }, [choices, editingTarget, enabled, executorLabelOf, intl, plan, t]);

  const resolvedSubmission = useMemo(() => {
    if (!plan) return { plan: undefined, emptyTaskIds: [] as string[] };
    return resolveOrchestrationForSubmission({
      plan,
      goalText,
      attachments,
      attachmentScopes,
      formatInheritedTask: (item) =>
        t("inheritedTaskTemplate", { executor: executorLabelOf(item) }),
      formatAttachmentRef: (files) => t("stepAttachmentRefPrefix", { files: files.join(", ") }),
    });
  }, [attachmentScopes, attachments, executorLabelOf, goalText, plan, t]);

  const summary = useMemo(
    () => (resolvedSubmission.plan ? buildPlanSummaryText(resolvedSubmission.plan) : ""),
    [resolvedSubmission.plan],
  );
  const allowEmptyTask = goalText.trim().length > 0;
  const taskIssues = useMemo(() => {
    const map = new Map<string, OrchestrationTaskIssue>();
    for (const item of tasks) {
      const issue = inspectOrchestrationTaskIssue(item, {
        roles,
        workflows,
        choices,
        allowEmptyTask,
      });
      if (issue) map.set(item.id, issue);
    }
    return map;
  }, [allowEmptyTask, choices, roles, tasks, workflows]);
  const usable = useCallback(
    (task: OrchestrationTask) =>
      inspectOrchestrationTaskIssue(task, { roles, workflows, choices }) === null,
    [roles, workflows, choices],
  );
  const valid = useMemo(
    () =>
      !resolvedSubmission.plan ||
      (resolvedSubmission.emptyTaskIds.length === 0 &&
        taskOrchestrationSchema.safeParse(resolvedSubmission.plan).success &&
        taskIssues.size === 0),
    [resolvedSubmission.emptyTaskIds.length, resolvedSubmission.plan, taskIssues],
  );

  const actions = useOrchestrationDraftActions({
    key,
    liveEditorText,
    tasks,
    editingTarget,
    clearModalEditor,
    onTargetSwitch,
  });

  const open = useCallback(
    (
      seed: TaskSeed | OrchestrationTask,
      stage = draft.plan.stages.length,
      parallel = false,
      entire = false,
    ) => {
      if (!("id" in seed) && draft.plan.stages.flat().length >= 24) return;
      const item =
        "id" in seed ? seed : { ...seed, task: "", id: createOrchestrationTaskId("task") };
      setEditing({ key, original: draft.plan, item, stage, parallel, entire });
    },
    [key, draft.plan],
  );

  const presets = useMemo(
    () => (enabled ? buildOrchestrationPresets({ t, roles, workflows, choices }) : []),
    [choices, enabled, roles, t, workflows],
  );
  // 仅在编辑「总需求」时提供 @模型/@角色 快捷点名；编辑具体步骤时让 @ 专注于文件/会话/插件引用。
  const mentions = useMemo(
    () =>
      enabled && editingTarget === "goal" && tasks.length < 24
        ? makeDispatchMentions(t, open, choices, roles, workflows)
        : undefined,
    [enabled, editingTarget, t, open, choices, roles, workflows, tasks.length],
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
    autoExit,
    editingTarget,
    activeTargetInfo,
    goalText,
    attachments,
    attachmentScopes,
    editor,
    workflows,
    plan,
    resolvedPlan: resolvedSubmission.plan,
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
    executorLabelOf,
    open,
    preview,
    close: clearModalEditor,
    commit: (item: OrchestrationTask) => {
      const next = preview(item);
      if (!next) return;
      const latest = readDraft(key);
      saveDraft(key, { ...latest, enabled: true, collapsed: false, plan: next });
      if (latest.editingTarget === item.id) onTargetSwitch?.(item.id, item.task);
      setEditing(null);
    },
    accept: () => acceptDraft(key, plan),
    ...actions,
  };
}

export type ComposerOrchestration = ReturnType<typeof useComposerOrchestration>;
