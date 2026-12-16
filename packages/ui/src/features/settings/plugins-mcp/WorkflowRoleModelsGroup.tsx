import { useMemo, useRef, useState } from "react";
import { RotateCcwIcon } from "lucide-react";
import { completeNewModelSelection } from "@lcode/provider";
import type { ModelSelectionView } from "@lcode/services";
import {
  LCODE_AGENT_PROVIDER,
  WORKFLOW_ACTOR_ROLES,
  type AgentColor,
  type ModelSelection,
  type WorkflowActorRole,
  type WorkflowRoleModelSelectionOverrides,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  ModelConfigSelect,
  type ModelSelectFooterAction,
  type ModelSelectGroup,
} from "@/features/composer/ModelConfigSelect.js";
import { ThoughtLevelCycleControl } from "@/features/composer/toolbar/ThoughtLevelCycleControl.js";
import { parseModelPickerValue } from "@/features/conversation/model/lcodeSessionProjection.js";
import { encodeCustomModelValue } from "@/features/settings/providers/model/lcodeCustomModelValue.js";
import { resolveModelDisplayName } from "@/features/settings/providers/model/modelSelectionGroups.js";
import { resolveModelThoughtOption } from "@/features/settings/providers/model/modelThoughtOption.js";
import { SettingsResourceGroupHeader } from "@/features/settings/shell/SettingsResourceGroupHeader.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { SUBAGENT_COLOR_CLASS } from "@/features/tool-calls/model/subagentColors.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { INHERIT_MODEL_VALUE, MODEL_ITEM_NEVER_LOCKED } from "./subagentOptions.js";

const ROLE_COLORS: Record<WorkflowActorRole, AgentColor> = {
  investigate: "cyan",
  plan: "purple",
  implement: "blue",
  review: "orange",
  summarize: "green",
};

export interface WorkflowRoleModelsGroupProps {
  disabled?: boolean;
  modelGroups: readonly ModelSelectGroup[];
  modelSelectionLoading: boolean;
  modelSelectionView: ModelSelectionView | null;
  onChange: (role: WorkflowActorRole, selection: ModelSelection | undefined) => Promise<void>;
  overrides: WorkflowRoleModelSelectionOverrides;
  query: string;
}

export function WorkflowRoleModelsGroup({
  disabled = false,
  modelGroups,
  modelSelectionLoading,
  modelSelectionView,
  onChange,
  overrides,
  query,
}: WorkflowRoleModelsGroupProps) {
  const { intl } = useLCodeIntl();
  const normalizedQuery = query.trim().toLowerCase();

  const visibleRoles = useMemo(() => {
    if (!normalizedQuery) return [...WORKFLOW_ACTOR_ROLES];
    return WORKFLOW_ACTOR_ROLES.filter((role) => {
      const name = intl.formatMessage({ id: `settings.subagents.workflowRole.${role}.name` });
      const description = intl.formatMessage({
        id: `settings.subagents.workflowRole.${role}.description`,
      });
      const selection = overrides[role];
      const modelText = selection ? `${selection.providerId}/${selection.modelId}` : "";
      return `${role} ${name} ${description} ${modelText}`.toLowerCase().includes(normalizedQuery);
    });
  }, [intl, normalizedQuery, overrides]);

  if (visibleRoles.length === 0) return null;

  return (
    <section className="space-y-3" data-testid="workflow-role-models-group">
      <div className="space-y-2">
        <div className="space-y-1">
          <SettingsResourceGroupHeader
            count={visibleRoles.length}
            title={intl.formatMessage({ id: "settings.subagents.group.workflowRoles" })}
          />
          <p className="text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "settings.subagents.workflowRoles.description" })}
          </p>
        </div>
        <SettingsNotice tone="neutral" role="note">
          {intl.formatMessage({ id: "settings.subagents.workflowRoles.independentNotice" })}
        </SettingsNotice>
      </div>
      <div className="overflow-hidden rounded-xl border border-card-border bg-card">
        {visibleRoles.map((role, index) => (
          <div key={role}>
            {index > 0 ? <div className="h-px bg-border/70" aria-hidden="true" /> : null}
            <WorkflowRoleModelRow
              disabled={disabled || modelSelectionLoading}
              modelGroups={modelGroups}
              modelSelectionView={modelSelectionView}
              onChange={(selection) => onChange(role, selection)}
              role={role}
              selection={overrides[role]}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

function WorkflowRoleModelRow({
  disabled,
  modelGroups,
  modelSelectionView,
  onChange,
  role,
  selection,
}: {
  disabled: boolean;
  modelGroups: readonly ModelSelectGroup[];
  modelSelectionView: ModelSelectionView | null;
  onChange: (selection: ModelSelection | undefined) => Promise<void>;
  role: WorkflowActorRole;
  selection: ModelSelection | undefined;
}) {
  const { intl } = useLCodeIntl();
  const [pending, setPending] = useState(false);
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const thoughtTriggerRef = useRef<HTMLSpanElement | null>(null);

  // 根因：此前引用了未定义的 settings.subagents.form.model.default，导致下拉项与触发器直接暴露原始 key。
  // 修复依据：统一复用与内置子智能体行一致的 settings.subagents.model.defaultMain（继承默认 / Inherit default）。
  const defaultLabel = intl.formatMessage({ id: "settings.subagents.model.defaultMain" });
  const roleName = intl.formatMessage({ id: `settings.subagents.workflowRole.${role}.name` });
  const roleDescription = intl.formatMessage({
    id: `settings.subagents.workflowRole.${role}.description`,
  });

  const value = selection
    ? encodeCustomModelValue(selection.providerId, selection.modelId)
    : INHERIT_MODEL_VALUE;

  const triggerLabel = useMemo(() => {
    if (!selection) return defaultLabel;
    return resolveModelDisplayName(modelGroups, value) ?? selection.modelId;
  }, [defaultLabel, modelGroups, selection, value]);

  const thoughtOption =
    selection === undefined || modelSelectionView === null
      ? null
      : resolveModelThoughtOption({
          modelSelectionView,
          providerId: selection.providerId,
          modelId: selection.modelId,
          ...(selection.options?.reasoningLevel === undefined
            ? {}
            : { currentValue: selection.options.reasoningLevel }),
        });

  const commit = async (next: ModelSelection | undefined) => {
    if (pending) return;
    setPending(true);
    try {
      await onChange(next);
    } finally {
      setPending(false);
    }
  };

  const handleModelValueChange = (nextValue: string) => {
    if (nextValue === INHERIT_MODEL_VALUE) {
      if (selection !== undefined) void commit(undefined);
      return;
    }
    const picked = parseModelPickerValue(nextValue);
    if (selection?.providerId === picked.providerId && selection.modelId === picked.modelId) {
      return;
    }
    const defaultReasoning =
      modelSelectionView === null
        ? undefined
        : completeNewModelSelection(modelSelectionView, picked)?.options?.reasoningLevel;
    // 与内置子智能体行一致：新模型只保存默认思考档位，不强塞标准速度档位（运行时继承会话速度）。
    void commit({
      providerId: picked.providerId,
      modelId: picked.modelId,
      ...(defaultReasoning ? { options: { reasoningLevel: defaultReasoning } } : {}),
    });
  };

  const handleReasoningChange = (reasoningLevel: string) => {
    if (!selection || selection.options?.reasoningLevel === reasoningLevel) return;
    void commit({
      ...selection,
      options: { ...selection.options, reasoningLevel },
    });
  };

  const footerActions = useMemo<ModelSelectFooterAction[]>(
    () => [
      {
        key: `workflow-role-default:${role}`,
        label: defaultLabel,
        onSelect: () => handleModelValueChange(INHERIT_MODEL_VALUE),
        selected: value === INHERIT_MODEL_VALUE,
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [defaultLabel, role, value, selection, modelSelectionView],
  );

  return (
    <div
      className="flex min-w-0 flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
      data-testid={`workflow-role-row-${role}`}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className={cn("size-2 shrink-0 rounded-full", SUBAGENT_COLOR_CLASS[ROLE_COLORS[role]])}
          />
          <span className="truncate text-ui-base font-medium text-foreground">{roleName}</span>
        </div>
        <p className="text-ui-sm text-foreground-subtle">{roleDescription}</p>
      </div>
      <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-1.5">
        <ModelConfigSelect
          modelGroups={modelGroups}
          normalizedValue={value}
          triggerLabel={triggerLabel}
          showManageModelsAction={false}
          lockReasonMessage=""
          isItemLocked={MODEL_ITEM_NEVER_LOCKED}
          onValueChange={handleModelValueChange}
          footerActions={footerActions}
          contentSide="top"
          contentAlign="end"
          focusSelectorOnClose={null}
          labelVisibilityClassName="inline-flex min-w-0"
          triggerClassName="h-8 w-fit max-w-52 min-w-0 justify-between rounded-lg border border-input-border bg-input px-3 py-1.5 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
          triggerLabelClassName="inline-flex min-w-0 truncate text-left"
          triggerTestId={`workflow-role-model-trigger-${role}`}
          disabled={disabled || pending}
        />
        {thoughtOption === null ? null : (
          <ThoughtLevelCycleControl
            intl={intl}
            option={thoughtOption}
            provider={LCODE_AGENT_PROVIDER}
            onCurrentValueCommit={handleReasoningChange}
            showInvalidCurrentValue
            disabled={disabled || pending}
            open={thoughtOpen}
            onOpenChange={setThoughtOpen}
            triggerRef={thoughtTriggerRef}
            restoreFocusSelector={null}
            labelVisibilityClassName="hidden sm:inline-flex"
            triggerClassName="h-8 shrink-0 rounded-lg px-2"
            onValueChange={handleReasoningChange}
          />
        )}
        {selection === undefined ? null : (
          <ControlHintTooltip
            title={intl.formatMessage({ id: "chat.permission.workflow.actorModels.reset" })}
          >
            <Button
              aria-label={intl.formatMessage({ id: "chat.permission.workflow.actorModels.reset" })}
              className="size-8 p-0"
              disabled={disabled || pending}
              onClick={() => void commit(undefined)}
              size="icon"
              type="button"
              variant="ghost"
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
          </ControlHintTooltip>
        )}
      </div>
    </div>
  );
}
