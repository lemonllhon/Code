/* eslint-disable max-lines -- 子智能体管理页集中维护作用域列表、表单和启用状态，避免状态分散 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { completeNewModelSelection } from "@lcode/provider";
import {
  LCODE_AGENT_PROVIDER,
  WORKFLOW_ACTOR_ROLES,
  type AgentColor,
  type AgentsCapability,
  type AgentSummary,
  type ModelSelection,
  type SubAgentConfig,
  type WorkflowActorRole,
  type WorkflowRoleModelSelectionOverrides,
} from "@lcode/shared";
import {
  SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS,
  SUBAGENT_NAME_MAX_LENGTH,
  SUBAGENT_NAME_MIN_LENGTH,
  SUBAGENT_NAME_PATTERN,
  isBuiltInSpecialistRoleName,
  isCoreBuiltInSubagentName,
} from "@lcode/shared/specialist-role-presets";
import type { ModelSelectionView } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { RadioGroup, RadioGroupItem } from "@/components/controls/RadioGroup.js";
import { RoleTeamManager } from "./RoleTeamManager.js";
import { ModelPlansPage } from "../model-plans/ModelPlansPage.js";
import {
  usePlanNavigation,
  type PlanNavigation,
  type PlanSection,
  type SubagentsTopTab,
} from "../model-plans/usePlanNavigation.js";
import { PlanBinding } from "../model-plans/PlanBinding.js";
import {
  buildPlanChoicesFromView,
  collectLocalSubagentProjects,
  formatPlanRuleBadgeText,
} from "../model-plans/planModelHelpers.js";
import type { ModelPlanMutation, ModelPlanState, RoleTeam } from "@lcode/shared";
import { SettingsSegmentedTabs } from "@/features/settings/shell/SettingsSegmentedTabs.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { SubagentsProjectConfigView } from "./SubagentsProjectConfigView.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { SettingsSearchInput } from "@/features/settings/shell/SettingsSearchInput.js";
import { toast } from "@/components/ui/toast.js";
import {
  ModelConfigSelect,
  type ModelSelectFooterAction,
  type ModelSelectGroup,
} from "@/features/composer/ModelConfigSelect.js";
import { cn } from "@/shared/lib/utils.js";
import { logger } from "@/shared/lib/logger.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useModelSelectionServiceView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { buildRegistryModelSelectGroups } from "@/features/settings/providers/model/modelSelectionGroups.js";
import { parseModelPickerValue } from "@/features/conversation/model/lcodeSessionProjection.js";
import {
  SUBAGENT_COLORS,
  SUBAGENT_COLOR_CLASS,
} from "@/features/tool-calls/model/subagentColors.js";
import { SettingsFormTextarea } from "@/features/settings/shell/SettingsFormTextarea.js";
import { SubagentReasoningField } from "./SubagentReasoningField.js";
import { SubagentModelOverrideControl } from "./SubagentModelOverrideControl.js";
import {
  refreshLoadedSubagentsStoreForWorkspace,
  useSubagentsStore,
} from "@/features/settings/plugins-mcp/store/subagentsStore.js";
import {
  broadcastSubagentsChanged,
  useSubagentsContextStore,
} from "@/features/settings/plugins-mcp/store/subagentsContextStore.js";
import { isReadOnlyRoleAgent } from "@/features/conversation/timeline/roleTeamPanelModel.js";
import { AgentListRow } from "./SubagentListRow.js";
import {
  PluginScopeMenu,
  getPluginWorkspaceKey,
  isPluginScopeWorkspaceConnected,
} from "./PluginScopeMenu.js";
import { useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import { PluginLoadingState, PluginSearchEmptyState } from "./PluginInstallEmptyState.js";
import {
  resolvePluginDisplayName,
  resolveUniquePluginListingByName,
} from "./pluginStoreListing.js";
import { usePluginManagementStore } from "@/features/settings/plugins-mcp/store/pluginManagementStore.js";
import { RoleTeamToolbar } from "./RoleTeamToolbar.js";
import { SubagentsCategoryView, type SubagentsCategoryTab } from "./SubagentsCategoryView.js";
import {
  INHERIT_MODEL_VALUE,
  MODEL_ITEM_NEVER_LOCKED,
  RISKY_TOOLS,
  TOOL_OPTIONS,
  createSubagentFormInitialState,
  createSubagentFormInitialStateKey,
  getBuiltInSubagentName,
  groupAgentsByScope,
  groupPluginAgentsById,
  isBuiltInAgent,
  isEditableUserAgent,
  isSubagentModelAvailable,
  isSubagentThoughtLevelAvailable,
  mergeTools,
  projectSettingsSubagents,
  resolveSubagentModelLabel,
  resolveSubagentThoughtOptionState,
  supportsEnabledToggle,
  supportsModelOverride,
  toPersistedModel,
  toSubagentModelSelection,
} from "./subagentOptions.js";

const AGENT_COLORS: AgentColor[] = [...SUBAGENT_COLORS];
const COLOR_DOT_CLASS: Record<AgentColor, string> = SUBAGENT_COLOR_CLASS;

interface SubagentsSectionProps {
  onManageModels: () => void;
  navigation: PlanNavigation;
}

export function SubagentSettings({
  section,
  navigate,
  activeWorkspacePath,
  activeWorkspaceIdentity,
}: {
  section: PlanSection;
  navigate: (section: PlanSection | "modelProvider") => void;
  activeWorkspacePath?: string | null;
  activeWorkspaceIdentity?: string;
}) {
  const initialScopeKey =
    activeWorkspacePath && !activeWorkspaceIdentity?.trim() ? activeWorkspacePath : "user";
  const navigation = usePlanNavigation(section, navigate, initialScopeKey);
  return section === "modelPlans" ? (
    <ModelPlansPage navigation={navigation} />
  ) : (
    <SubagentsSection navigation={navigation} onManageModels={() => navigate("modelProvider")} />
  );
}

function FormFieldLabel({ children }: { children: string }) {
  return (
    <label className="mb-1.5 block text-ui-base font-medium text-foreground-subtle">
      {children}
    </label>
  );
}

const READ_ONLY_TOOL_NAME_SET = new Set<string>(SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS);

function ToolCheckbox({
  checked,
  disabled,
  label,
  onToggle,
}: {
  checked: boolean;
  disabled: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <label
      className={cn(
        "flex min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left transition-colors",
        disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-surface-hover",
      )}
    >
      <span className="flex size-6 shrink-0 items-center justify-center">
        <Checkbox checked={checked} disabled={disabled} onCheckedChange={() => onToggle()} />
      </span>
      <span className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
        {label}
      </span>
      {RISKY_TOOLS.has(label) ? (
        <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
      ) : null}
    </label>
  );
}

function SubagentForm({
  initial,
  existingCustomNames,
  includeUserScope = true,
  lockScope = Boolean(initial),
  modelSelectionView,
  modelSelectionLoading,
  modelSelectGroups,
  onManageModels,
  onDirtyChange,
  footerLeft,
  onCancel,
  saving,
  onSave,
  scopeKey,
  workspaceOptions,
  onScopeKeyChange,
}: {
  initial?: AgentSummary;
  existingCustomNames: ReadonlySet<string>;
  includeUserScope?: boolean;
  lockScope?: boolean;
  modelSelectionView?: ModelSelectionView | null;
  modelSelectionLoading: boolean;
  modelSelectGroups: readonly ModelSelectGroup[];
  onManageModels?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  footerLeft?: ReactNode;
  onCancel: () => void;
  saving: boolean;
  onSave: (config: SubAgentConfig) => Promise<void>;
  scopeKey: string;
  workspaceOptions: Array<{ key: string; label: string; remote?: boolean }>;
  onScopeKeyChange: (scopeKey: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const initialFormStateKey = createSubagentFormInitialStateKey(initial);
  const initialFormState = useMemo(
    () => createSubagentFormInitialState(initial),
    [initial, initialFormStateKey],
  );
  const initialReadOnly = useMemo(
    () => (initial ? isReadOnlyRoleAgent(initial) : false),
    [initial],
  );
  const initialMaxTurnsText = useMemo(
    () => (initial?.maxTurns !== undefined ? String(initial.maxTurns) : ""),
    [initial],
  );
  const previousInitialFormStateKeyRef = useRef(initialFormStateKey);
  const [name, setName] = useState(initialFormState.name);
  const [description, setDescription] = useState(initialFormState.description);
  const [color, setColor] = useState<AgentColor>(initialFormState.color);
  const [model, setModel] = useState(initialFormState.model);
  const [thoughtLevel, setThoughtLevel] = useState(initialFormState.thoughtLevel);
  const [injectAgentsMd, setInjectAgentsMd] = useState(initialFormState.injectAgentsMd);
  const [inheritAllTools, setInheritAllTools] = useState(initialFormState.inheritAllTools);
  const [selectedTools, setSelectedTools] = useState<string[]>(initialFormState.selectedTools);
  const [readOnlyProtection, setReadOnlyProtection] = useState(initialReadOnly);
  const [maxTurnsText, setMaxTurnsText] = useState(initialMaxTurnsText);
  const [systemPrompt, setSystemPrompt] = useState(initialFormState.systemPrompt);
  const [nameError, setNameError] = useState<string | null>(null);
  const [descriptionError, setDescriptionError] = useState<string | null>(null);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [maxTurnsError, setMaxTurnsError] = useState<string | null>(null);
  const inheritModelLabel = intl.formatMessage({
    id: "settings.plans.auto",
  });
  const handleModelChange = useCallback(
    (nextModel: string) => {
      if (nextModel === model) {
        return;
      }
      setModel(nextModel);
      const identity = toPersistedModel(nextModel);
      const selected =
        identity && modelSelectionView
          ? completeNewModelSelection(modelSelectionView, parseModelPickerValue(identity))
          : undefined;
      setThoughtLevel(selected?.options?.reasoningLevel ?? "");
      setModelError(null);
    },
    [model, modelSelectionView],
  );
  const persistedModel = toPersistedModel(model);
  const modelAvailable = isSubagentModelAvailable(modelSelectGroups, model, modelSelectionLoading);
  // 候选已明确失效时仍展示原型号会误导用户；只改触发器文案，不清空草稿或补回候选。
  // 非 ready 阶段由可用性函数保留原意图，不能把读取失败当成模型被删除。
  const modelTriggerLabel = modelAvailable
    ? resolveSubagentModelLabel({
        inheritLabel: inheritModelLabel,
        modelGroups: modelSelectGroups,
        model,
      })
    : intl.formatMessage({ id: "settings.subagents.model.select" });
  const footerActions = useMemo<ModelSelectFooterAction[]>(
    () => [
      {
        key: "subagent-model:inherit",
        label: inheritModelLabel,
        onSelect: () => handleModelChange(INHERIT_MODEL_VALUE),
        selected: model === INHERIT_MODEL_VALUE,
      },
    ],
    [handleModelChange, inheritModelLabel, model],
  );
  const thoughtLevelState = resolveSubagentThoughtOptionState({
    model,
    modelAvailable,
    modelSelectionView,
    modelSelectionLoading,
    thoughtLevel,
  });
  const thoughtLevelInvalid = Boolean(
    persistedModel &&
    thoughtLevel &&
    modelAvailable &&
    !isSubagentThoughtLevelAvailable(thoughtLevelState, thoughtLevel),
  );
  const isDirty = useMemo(
    () =>
      name !== initialFormState.name ||
      description !== initialFormState.description ||
      color !== initialFormState.color ||
      model !== initialFormState.model ||
      thoughtLevel !== initialFormState.thoughtLevel ||
      injectAgentsMd !== initialFormState.injectAgentsMd ||
      inheritAllTools !== initialFormState.inheritAllTools ||
      readOnlyProtection !== initialReadOnly ||
      maxTurnsText !== initialMaxTurnsText ||
      systemPrompt !== initialFormState.systemPrompt ||
      selectedTools.join("\u0000") !== initialFormState.selectedTools.join("\u0000"),
    [
      color,
      description,
      inheritAllTools,
      initialFormState,
      initialMaxTurnsText,
      initialReadOnly,
      injectAgentsMd,
      maxTurnsText,
      model,
      name,
      readOnlyProtection,
      selectedTools,
      systemPrompt,
      thoughtLevel,
    ],
  );
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);
  const selectedColorIndex = Math.max(0, AGENT_COLORS.indexOf(color));

  useEffect(() => {
    if (previousInitialFormStateKeyRef.current === initialFormStateKey) {
      return;
    }
    previousInitialFormStateKeyRef.current = initialFormStateKey;
    const nextInitialState = createSubagentFormInitialState(initial);

    // 保存/刷新后表单组件可能复用旧实例；必须按最新 agent 快照回灌字段，
    // 否则已写入 Markdown 的 model 会继续停留在本地 inherit 状态。
    setName(nextInitialState.name);
    setDescription(nextInitialState.description);
    setColor(nextInitialState.color);
    setModel(nextInitialState.model);
    setThoughtLevel(nextInitialState.thoughtLevel);
    setInjectAgentsMd(nextInitialState.injectAgentsMd);
    setInheritAllTools(nextInitialState.inheritAllTools);
    setSelectedTools(nextInitialState.selectedTools);
    setReadOnlyProtection(initial ? isReadOnlyRoleAgent(initial) : false);
    setMaxTurnsText(initial?.maxTurns !== undefined ? String(initial.maxTurns) : "");
    setSystemPrompt(nextInitialState.systemPrompt);
    setNameError(null);
    setDescriptionError(null);
    setPromptError(null);
    setModelError(null);
    setMaxTurnsError(null);
  }, [initial, initialFormStateKey]);

  const validate = (): boolean => {
    const trimmedName = name.trim();
    const loweredName = trimmedName.toLowerCase();
    let valid = true;
    if (
      trimmedName.length < SUBAGENT_NAME_MIN_LENGTH ||
      trimmedName.length > SUBAGENT_NAME_MAX_LENGTH
    ) {
      setNameError(
        intl.formatMessage(
          { id: "settings.subagents.form.validation.nameLength" },
          { min: String(SUBAGENT_NAME_MIN_LENGTH), max: String(SUBAGENT_NAME_MAX_LENGTH) },
        ),
      );
      valid = false;
    } else if (!SUBAGENT_NAME_PATTERN.test(trimmedName)) {
      setNameError(
        intl.formatMessage({
          id: "settings.subagents.nameValidationUnderscore",
        }),
      );
      valid = false;
    } else if (isCoreBuiltInSubagentName(trimmedName)) {
      setNameError(intl.formatMessage({ id: "settings.subagents.form.nameReservedError" }));
      valid = false;
    } else if (existingCustomNames.has(loweredName)) {
      setNameError(intl.formatMessage({ id: "settings.subagents.form.nameDuplicateError" }));
      valid = false;
    } else {
      setNameError(null);
    }
    if (!description.trim()) {
      setDescriptionError(
        intl.formatMessage({
          id: "settings.subagents.form.validation.descriptionRequired",
        }),
      );
      valid = false;
    } else {
      setDescriptionError(null);
    }
    if (!systemPrompt.trim()) {
      setPromptError(
        intl.formatMessage({
          id: "settings.subagents.form.validation.promptRequired",
        }),
      );
      valid = false;
    } else {
      setPromptError(null);
    }
    const trimmedTurns = maxTurnsText.trim();
    if (trimmedTurns) {
      const parsedTurns = Number(trimmedTurns);
      if (
        !/^\d+$/u.test(trimmedTurns) ||
        !Number.isInteger(parsedTurns) ||
        parsedTurns < 1 ||
        parsedTurns > 200
      ) {
        setMaxTurnsError(intl.formatMessage({ id: "settings.subagents.form.maxTurnsError" }));
        valid = false;
      } else {
        setMaxTurnsError(null);
      }
    } else {
      setMaxTurnsError(null);
    }
    // 不可用模型会展示为“选择模型”，保存时也必须阻止历史值被静默写回。
    if (!isSubagentModelAvailable(modelSelectGroups, model, modelSelectionLoading)) {
      setModelError(
        intl.formatMessage({
          id: "settings.subagents.form.validation.modelUnavailable",
        }),
      );
      valid = false;
    } else {
      setModelError(null);
    }
    if (thoughtLevelInvalid) {
      valid = false;
    }
    return valid;
  };

  const toggleTool = (tool: string) => {
    setInheritAllTools(false);
    setSelectedTools((current) => {
      const adding = !current.includes(tool);
      // 显式勾选写工具时自动关闭只读保护，避免隐藏的 disallowedTools/plan 在运行时悄悄阻断用户选中的工具。
      if (adding && READ_ONLY_TOOL_NAME_SET.has(tool)) {
        setReadOnlyProtection(false);
      }
      return adding ? [...current, tool] : current.filter((item) => item !== tool);
    });
  };

  const handleToolsModeChange = (value: string) => {
    const nextInheritAllTools = value === "all";
    setInheritAllTools(nextInheritAllTools);
    if (!nextInheritAllTools && selectedTools.length === 0) {
      setSelectedTools(
        readOnlyProtection
          ? TOOL_OPTIONS.filter((tool) => !READ_ONLY_TOOL_NAME_SET.has(tool))
          : [...TOOL_OPTIONS],
      );
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!validate()) {
      return;
    }
    const selection = toSubagentModelSelection(
      persistedModel,
      thoughtLevel,
      initial?.modelSelection,
    );
    // 只有主动解除 plan 保护才移除其配套禁令，普通编辑须保留自定义工具限制。
    const previousDisallowed = initial?.disallowedTools ?? [];
    const baseDisallowed =
      initialReadOnly && !readOnlyProtection
        ? previousDisallowed.filter((tool) => !READ_ONLY_TOOL_NAME_SET.has(tool))
        : previousDisallowed;
    const nextDisallowed = readOnlyProtection
      ? [...new Set([...baseDisallowed, ...SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS])]
      : baseDisallowed.length > 0
        ? baseDisallowed
        : undefined;
    const nextPermissionMode = readOnlyProtection
      ? "plan"
      : initial?.permissionMode === "auto"
        ? "auto"
        : undefined;
    const trimmedTurns = maxTurnsText.trim();
    const parsedMaxTurns = trimmedTurns ? Number(trimmedTurns) : undefined;
    await onSave({
      name: name.trim(),
      description: description.trim(),
      systemPrompt: systemPrompt.trim(),
      color,
      injectAgentsMd,
      ...(selection ? { modelSelection: selection } : {}),
      tools: inheritAllTools
        ? undefined
        : mergeTools(selectedTools, initialFormState.preservedTools),
      ...(nextDisallowed ? { disallowedTools: nextDisallowed } : {}),
      skills: initial?.skills,
      ...(nextPermissionMode ? { permissionMode: nextPermissionMode } : {}),
      ...(parsedMaxTurns !== undefined ? { maxTurns: parsedMaxTurns } : {}),
      ...(initial?.background !== undefined ? { background: initial.background } : {}),
      mcpServers: initial?.mcpServers,
    });
  };

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
      <DialogBody className="min-h-0 flex-1 space-y-3 overflow-y-auto pt-1">
        <div className="flex justify-end">
          <label className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            <span className="shrink-0 text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "settings.scope.label" })}
            </span>
            <PluginScopeMenu
              align="end"
              disabled={lockScope}
              includeUser={includeUserScope}
              selectedScopeKey={scopeKey}
              workspaceOptions={workspaceOptions}
              onScopeKeyChange={onScopeKeyChange}
            />
          </label>
        </div>
        <div className="grid gap-3 md:grid-cols-[minmax(12rem,14rem)_auto_minmax(0,1fr)] md:items-start">
          <div className="space-y-1.5">
            <FormFieldLabel>
              {intl.formatMessage({ id: "settings.subagents.form.name.label" })}
            </FormFieldLabel>
            <Input
              type="text"
              size="lg"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (nameError) setNameError(null);
              }}
              placeholder={intl.formatMessage({ id: "settings.subagents.form.name.placeholder" })}
            />
            {nameError ? <p className="text-ui-base text-destructive">{nameError}</p> : null}
          </div>
          <div className="space-y-1.5">
            <FormFieldLabel>
              {intl.formatMessage({ id: "settings.subagents.form.color.label" })}
            </FormFieldLabel>
            <RadioGroup
              aria-label={intl.formatMessage({ id: "settings.subagents.form.color.label" })}
              value={color}
              onValueChange={(next) => setColor(next as AgentColor)}
              className="relative inline-grid w-full max-w-56 grid-cols-8 gap-0 rounded-lg border border-input-border bg-input p-1"
            >
              <span
                className="pointer-events-none absolute top-1 size-6 rounded-full border border-border-hover bg-surface shadow-xs transition-[left]"
                style={{
                  left: `calc(0.25rem + ((100% - 0.5rem) / ${AGENT_COLORS.length}) * ${selectedColorIndex})`,
                }}
                aria-hidden="true"
              />
              {AGENT_COLORS.map((option) => (
                <RadioGroupItem
                  key={option}
                  value={option}
                  aria-label={intl.formatMessage({ id: `settings.subagents.color.${option}` })}
                  className="relative z-10 flex size-6 items-center justify-center rounded-full hover:bg-hover"
                >
                  <span className={cn("size-3.5 rounded-full", COLOR_DOT_CLASS[option])} />
                </RadioGroupItem>
              ))}
            </RadioGroup>
          </div>
          <div className="space-y-1.5">
            <FormFieldLabel>
              {intl.formatMessage({ id: "settings.subagents.form.model.label" })}
            </FormFieldLabel>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <ModelConfigSelect
                modelGroups={modelSelectGroups}
                normalizedValue={model}
                triggerLabel={modelTriggerLabel}
                showManageModelsAction={Boolean(onManageModels)}
                lockReasonMessage=""
                isItemLocked={MODEL_ITEM_NEVER_LOCKED}
                onValueChange={handleModelChange}
                footerActions={footerActions}
                manageModelsLabel={intl.formatMessage({
                  id: "chat.toolbar.model.manageModels",
                })}
                onManageModels={onManageModels}
                // 聊天工具栏的模型菜单默认向上弹；Subagents add/edit 表单位于设置页正文，
                // 菜单项应贴着按钮下方展开，避免覆盖上面的表单字段。
                contentSide="bottom"
                focusSelectorOnClose={null}
                labelVisibilityClassName="inline-flex min-w-0"
                triggerClassName="h-8 w-fit max-w-full min-w-0 justify-between rounded-lg border border-input-border bg-input bg-clip-border px-3 py-1.5 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
                triggerLabelClassName="inline-flex min-w-0 truncate text-left"
              />
              <SubagentReasoningField
                intl={intl}
                state={thoughtLevelState}
                disabled={saving}
                labelVisibilityClassName="inline-flex min-w-0"
                onValueCommit={setThoughtLevel}
              />
            </div>
            {modelError ? <p className="text-ui-base text-destructive">{modelError}</p> : null}
            {thoughtLevelInvalid ? (
              <p className="text-ui-base text-destructive">
                {intl.formatMessage({
                  id: "settings.subagents.form.validation.thoughtLevelUnavailable",
                })}
              </p>
            ) : null}
          </div>
        </div>

        <div className="space-y-1.5">
          <FormFieldLabel>
            {intl.formatMessage({
              id: "settings.subagents.form.description.label",
            })}
          </FormFieldLabel>
          <Input
            type="text"
            size="lg"
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
              if (descriptionError) setDescriptionError(null);
            }}
            placeholder={intl.formatMessage({
              id: "settings.subagents.form.description.placeholder",
            })}
          />
          {descriptionError ? (
            <p className="text-ui-base text-destructive">{descriptionError}</p>
          ) : null}
        </div>

        <div className="space-y-2 pt-1">
          <FormFieldLabel>
            {intl.formatMessage({ id: "settings.subagents.form.tools.label" })}
          </FormFieldLabel>
          <div className="flex min-w-0 items-center gap-2">
            <Select
              value={inheritAllTools ? "all" : "custom"}
              onValueChange={handleToolsModeChange}
            >
              <SelectTrigger size="lg" className="w-fit justify-between">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {intl.formatMessage({
                    id: "settings.subagents.form.tools.mode.all",
                  })}
                </SelectItem>
                <SelectItem value="custom">
                  {intl.formatMessage({
                    id: "settings.subagents.form.tools.mode.custom",
                  })}
                </SelectItem>
              </SelectContent>
            </Select>
            <span className="min-w-0 text-ui-base font-normal text-foreground-subtle">
              {intl.formatMessage({
                id: "settings.subagents.form.tools.card.title",
              })}
            </span>
          </div>
          {inheritAllTools ? null : (
            <div className="rounded-lg border border-border bg-card p-1">
              <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
                {TOOL_OPTIONS.map((tool) => (
                  <ToolCheckbox
                    key={tool}
                    checked={selectedTools.includes(tool)}
                    disabled={false}
                    label={tool}
                    onToggle={() => toggleTool(tool)}
                  />
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_14rem] md:items-start">
          <div className="flex items-start justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
            <div className="min-w-0 space-y-0.5">
              <p className="text-ui-base font-medium text-foreground">
                {intl.formatMessage({ id: "settings.subagents.form.readOnlyLabel" })}
              </p>
              <p className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "settings.subagents.form.readOnlyDescription" })}
              </p>
            </div>
            <Switch
              checked={readOnlyProtection}
              onCheckedChange={(checked) => {
                setReadOnlyProtection(checked);
                if (checked && !inheritAllTools) {
                  setSelectedTools((current) =>
                    current.filter((tool) => !READ_ONLY_TOOL_NAME_SET.has(tool)),
                  );
                }
              }}
              aria-label={intl.formatMessage({ id: "settings.subagents.form.readOnlyLabel" })}
            />
          </div>
          <div className="space-y-1.5">
            <FormFieldLabel>
              {intl.formatMessage({ id: "settings.subagents.form.maxTurnsLabel" })}
            </FormFieldLabel>
            <Input
              type="text"
              inputMode="numeric"
              size="lg"
              value={maxTurnsText}
              onChange={(event) => {
                setMaxTurnsText(event.target.value);
                if (maxTurnsError) setMaxTurnsError(null);
              }}
              placeholder={intl.formatMessage({
                id: "settings.subagents.form.maxTurnsPlaceholder",
              })}
            />
            {maxTurnsError ? <p className="text-ui-sm text-destructive">{maxTurnsError}</p> : null}
          </div>
        </div>

        <div className="space-y-1.5">
          <FormFieldLabel>
            {intl.formatMessage({
              id: "settings.subagents.form.systemPrompt.label",
            })}
          </FormFieldLabel>
          <SettingsFormTextarea
            value={systemPrompt}
            onChange={(event) => {
              setSystemPrompt(event.target.value);
              if (promptError) setPromptError(null);
            }}
            rows={3}
            className="max-h-56 min-h-16 resize-y overflow-y-auto text-ui-base"
            placeholder={intl.formatMessage({
              id: "settings.subagents.form.systemPrompt.placeholder",
            })}
          />
          {promptError ? <p className="text-ui-base text-destructive">{promptError}</p> : null}
        </div>

        <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-card px-3 py-2.5">
          <p className="min-w-0 text-ui-base font-medium text-foreground">
            {intl.formatMessage({
              id: "settings.subagents.form.injectAgentsMd.label",
            })}
          </p>
          <Switch
            checked={injectAgentsMd}
            onCheckedChange={setInjectAgentsMd}
            aria-label={intl.formatMessage({
              id: "settings.subagents.form.injectAgentsMd.label",
            })}
          />
        </div>
      </DialogBody>
      <DialogFooter className="sm:items-center sm:justify-between">
        <div>{footerLeft}</div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="lg" onClick={onCancel} disabled={saving}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button type="submit" variant="default" size="lg" disabled={saving}>
            {saving
              ? intl.formatMessage({ id: "common.saving" })
              : intl.formatMessage({ id: "common.save" })}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

function SubagentsSection({ onManageModels, navigation }: SubagentsSectionProps) {
  const { intl, locale } = useLCodeIntl();
  const confirmDialog = useConfirmDialog();
  const plugins = usePluginManagementStore((state) => state.plugins);
  const availablePlugins = usePluginManagementStore((state) => state.availablePlugins);
  const initializePlugins = usePluginManagementStore((state) => state.initialize);
  const localHostServices = useBaseWorkspaceServices();
  const { settings } = useSettings();
  const modelSelectionRead = useModelSelectionServiceView(localHostServices.modelSelectionService);
  const modelSelectionView =
    modelSelectionRead.state.status === "ready" ? modelSelectionRead.state.view : null;
  // 非 Ready 生命周期均保留表单中的模型意图；error/unavailable 不能被误判成模型已失效。
  const modelSelectionLoading = modelSelectionRead.state.status !== "ready";
  const tabs = useTabStore((state) => state.tabs);
  const workspaceTabs = useMemo(() => {
    const seen = new Set<string>();
    return (
      tabs
        .filter(isWorkspaceTab)
        .filter(isPluginScopeWorkspaceConnected)
        // Subagent Settings 只管理 Local Environment；远程配置浏览/编辑是独立产品能力。
        .filter((tab) => !tab.remoteTarget && !tab.remoteSessionId && !tab.workspaceIdentity)
        .filter((tab) => {
          const key = getPluginWorkspaceKey(tab);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
    );
  }, [tabs]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [teamData, setTeamData] = useState<{
    path: string;
    plans?: ModelPlanState;
    teams: RoleTeam[];
    projectRoleTeams?: Record<string, string[]>;
    selected: string[];
  }>();
  const [workflowRoleOverrides, setWorkflowRoleOverrides] =
    useState<WorkflowRoleModelSelectionOverrides>({});
  const [autoRoleDelegation, setAutoRoleDelegation] = useState(true);
  const [capability, setCapability] = useState<AgentsCapability | null>(null);
  // 根因：初始 loading 为 false 时，挂载首帧在首次 list() 返回前会先闪现默认首位项目再跳回目标历史项目。
  // 修复依据：首次挂载必触发 loadAgents，直接以 loading=true 起始，待首轮目录就绪后一次性渲染目标项目。
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentSummary | null>(null);
  const [customizingTemplate, setCustomizingTemplate] = useState<AgentSummary | null>(null);
  const [saving, setSaving] = useState(false);
  const [operatingAgentId, setOperatingAgentId] = useState<string | null>(null);
  const {
    scopeKey: selectedScopeKey,
    setScopeKey: setSelectedScopeKey,
    subagentsTab,
    setSubagentsTab,
  } = navigation;
  const [lastProjectKey, setLastProjectKey] = useState(
    selectedScopeKey !== "user" ? selectedScopeKey : "",
  );
  const [draftScopeKey, setDraftScopeKey] = useState("user");
  const [selectedCategoryTab, setSelectedCategoryTab] = useState<SubagentsCategoryTab | null>(null);
  const formDirtyRef = useRef(false);
  const localProjects = useMemo(() => {
    const boundPaths = [
      ...Object.keys(teamData?.plans?.projects ?? {}),
      ...Object.keys(teamData?.projectRoleTeams ?? {}),
    ];
    return collectLocalSubagentProjects({
      workspaceTabs,
      settings,
      boundPaths,
      defaultWorkspaceLabel: intl.formatMessage({
        id: "settings.subagents.projectPicker.defaultWorkspace",
      }),
    });
  }, [intl, settings, teamData?.plans?.projects, teamData?.projectRoleTeams, workspaceTabs]);
  const activeTopTab: SubagentsTopTab =
    subagentsTab ?? (selectedScopeKey !== "user" ? "projects" : "roles");
  const hasLoadedCatalog = teamData !== undefined;
  const selectedProject = useMemo(() => {
    if (activeTopTab !== "projects") return undefined;
    const candidateKey = selectedScopeKey !== "user" ? selectedScopeKey : lastProjectKey;
    return localProjects.find((project) => project.key === candidateKey) ?? localProjects[0];
  }, [activeTopTab, lastProjectKey, localProjects, selectedScopeKey]);
  // 根因：从模型方案页返回时，历史绑定项目尚未在首帧进入 localProjects，提前回退会覆盖保留的 selectedScopeKey。
  // 修复依据：在首轮目录加载完成前保留导航传入的 selectedScopeKey 用于请求，加载后再对真正失效的项目回退。
  useEffect(() => {
    if (activeTopTab === "projects") {
      if (!hasLoadedCatalog && selectedScopeKey !== "user") return;
      const nextKey = selectedProject?.key ?? "user";
      if (nextKey !== selectedScopeKey) setSelectedScopeKey(nextKey);
      if (selectedProject && selectedProject.key !== lastProjectKey) {
        setLastProjectKey(selectedProject.key);
      }
    } else if (selectedScopeKey !== "user") {
      setSelectedScopeKey("user");
    }
  }, [
    activeTopTab,
    hasLoadedCatalog,
    lastProjectKey,
    selectedProject,
    selectedScopeKey,
    setSelectedScopeKey,
  ]);
  const targetWorkspacePath =
    activeTopTab === "projects"
      ? !hasLoadedCatalog && selectedScopeKey !== "user"
        ? selectedScopeKey
        : (selectedProject?.workspacePath ?? "")
      : "";
  const targetWorkspaceIdentity = undefined;
  const { broadcastService, pluginManagementService, subagentsService } = localHostServices;
  const activeScope = activeTopTab === "projects" && targetWorkspacePath ? "workspace" : "user";
  const latestRequestIdRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);
  const initializedPluginKeysRef = useRef(new Set<string>());
  const pluginInventoryWorkspacePath = targetWorkspacePath || workspaceTabs[0]?.workspacePath;
  const chatModelSelectGroups = useMemo(() => {
    if (!modelSelectionView) return [];
    return buildRegistryModelSelectGroups(LCODE_AGENT_PROVIDER, modelSelectionView, {
      apiKeyLabel: intl.formatMessage({
        id: "settings.modelProvider.apiKey",
      }),
    });
  }, [intl, modelSelectionView]);
  const planChoices = useMemo(() => {
    if (!modelSelectionView) return [];
    return buildPlanChoicesFromView(
      modelSelectionView,
      intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
    );
  }, [intl, modelSelectionView]);
  const subagentModelSelectGroups = chatModelSelectGroups;
  const loadAgents = useCallback(
    async (showBlockingLoading: boolean) => {
      // 根因：首次目录返回前，initializePlugins 完成触发的 loadAgents(false) 会提前清空 loading，导致历史项目尚未载入就闪现首位项目。
      // 修复依据：首次目录加载成功前始终维持阻塞加载态，仅在首轮就绪后允许就地静默刷新。
      const blocking = showBlockingLoading || !hasLoadedOnceRef.current;
      setLoading(blocking);
      setRefreshing(!blocking);
      setError(null);
      const requestId = ++latestRequestIdRef.current;
      try {
        const result = await subagentsService.list({
          workspacePath: targetWorkspacePath ?? "",
          workspaceIdentity: targetWorkspaceIdentity,
          provider: LCODE_AGENT_PROVIDER,
          mode: activeScope === "user" ? "settingsUserOnly" : "teamManagement",
        });
        if (requestId !== latestRequestIdRef.current) {
          return;
        }
        // 插件 agent 是运行时 profile 的只读投影；设置页展示它们，但仍不展示工作区级编辑入口。
        setAgents(projectSettingsSubagents(result));
        setTeamData(
          result.roleTeams
            ? {
                path: targetWorkspacePath,
                plans: result.modelPlans,
                teams: result.roleTeams,
                projectRoleTeams: result.projectRoleTeams,
                selected: result.selectedTeamIds ?? [],
              }
            : undefined,
        );
        setWorkflowRoleOverrides(result.workflowRoleModelOverrides ?? {});
        setAutoRoleDelegation(result.autoRoleDelegation !== false);
        setCapability(result.capability);
        hasLoadedOnceRef.current = true;
        setLoading(false);
        setRefreshing(false);
      } catch (loadError) {
        if (requestId !== latestRequestIdRef.current) {
          return;
        }
        setLoading(false);
        setRefreshing(false);
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      }
    },
    [subagentsService, activeScope, targetWorkspaceIdentity, targetWorkspacePath],
  );

  const refresh = useCallback(async () => {
    await loadAgents(false);
  }, [loadAgents]);

  const currentRefresh = useRef(refresh);
  useEffect(() => {
    currentRefresh.current = refresh;
  }, [refresh]);

  // 根因：切换项目或顶层页签时无条件 setLoading(true) 会卸载整块视图并闪现加载态。
  // 修复依据：仅首次冷加载展示阻塞加载态，后续切换保持现有 DOM 并就地静默刷新。
  useEffect(() => {
    void loadAgents(!hasLoadedOnceRef.current);
  }, [loadAgents]);

  useEffect(() => {
    if (!pluginInventoryWorkspacePath) return;
    const initKey = `${activeScope}:${pluginInventoryWorkspacePath}`;
    if (initializedPluginKeysRef.current.has(initKey)) return;
    initializedPluginKeysRef.current.add(initKey);
    let active = true;
    // 冷启动 seed 晚于文件首读，按作用域与路径去重初始化，避免切换项目时重复触发二次刷新。
    void (async () => {
      try {
        await initializePlugins({
          workspacePath: pluginInventoryWorkspacePath,
          workspaceIdentity: targetWorkspaceIdentity,
          configScope: activeScope === "user" ? "user" : undefined,
          pluginService: pluginManagementService,
        });
        if (active) await currentRefresh.current();
      } catch (initializationError) {
        initializedPluginKeysRef.current.delete(initKey);
        if (active)
          logger.warn("[subagents] 插件资源初始化失败，保留当前列表", initializationError);
      }
    })();
    return () => {
      active = false;
    };
  }, [
    activeScope,
    initializePlugins,
    pluginInventoryWorkspacePath,
    pluginManagementService,
    targetWorkspaceIdentity,
  ]);

  const refreshMentionStore = useCallback(
    async (forceHostWide = false) => {
      // 用户作用域或全局自动分工变更刷新同宿主机全部已加载桶（含 worktree 与多开工作区），并广播跨窗口同步。
      if (forceHostWide || activeScope === "user" || !targetWorkspacePath) {
        const legacyStore = useSubagentsStore.getState();
        await Promise.all([
          useSubagentsContextStore
            .getState()
            .refreshHostBuckets(subagentsService, targetWorkspaceIdentity),
          legacyStore.workspacePath && legacyStore.workspaceIdentity === null
            ? legacyStore.refresh(subagentsService)
            : Promise.resolve(),
        ]);
        broadcastSubagentsChanged(broadcastService, targetWorkspaceIdentity);
        return;
      }
      await refreshLoadedSubagentsStoreForWorkspace({
        workspacePath: targetWorkspacePath,
        workspaceIdentity: targetWorkspaceIdentity,
        subagentsService,
      });
      broadcastSubagentsChanged(broadcastService, targetWorkspaceIdentity);
    },
    [activeScope, broadcastService, subagentsService, targetWorkspaceIdentity, targetWorkspacePath],
  );

  const handleSave = useCallback(
    async (config: SubAgentConfig) => {
      setSaving(true);
      try {
        if (editingAgent) {
          await subagentsService.updateAgent({
            agentId: editingAgent.id,
            config,
            oldFilePath: editingAgent.path,
            provider: LCODE_AGENT_PROVIDER,
            scope: editingAgent.scope === "workspace" ? "workspace" : "user",
            workspacePath: editingAgent.projectPath ?? targetWorkspacePath ?? undefined,
            workspaceIdentity: targetWorkspaceIdentity,
          });
        } else {
          // 创建/自定义内置副本按弹框独立草稿作用域落盘，不污染外层页面的作用域选择。
          const draftProject = localProjects.find((project) => project.key === draftScopeKey);
          const createScope = draftProject ? "workspace" : "user";
          await subagentsService.createAgent({
            config,
            provider: LCODE_AGENT_PROVIDER,
            scope: createScope,
            workspacePath: draftProject?.workspacePath ?? targetWorkspacePath ?? undefined,
            workspaceIdentity: targetWorkspaceIdentity,
          });
          if (draftScopeKey !== selectedScopeKey) {
            if (draftScopeKey === "user") {
              setSubagentsTab("roles");
              setSelectedScopeKey("user");
            } else {
              setLastProjectKey(draftScopeKey);
              setSubagentsTab("projects");
              setSelectedScopeKey(draftScopeKey);
            }
          }
        }
        formDirtyRef.current = false;
        setShowForm(false);
        setEditingAgent(null);
        setCustomizingTemplate(null);
        setSelectedCategoryTab("custom");
        await Promise.all([refresh(), refreshMentionStore(true)]);
      } catch (saveError) {
        toast(saveError instanceof Error ? saveError.message : String(saveError));
      } finally {
        setSaving(false);
      }
    },
    [
      draftScopeKey,
      editingAgent,
      localProjects,
      refresh,
      refreshMentionStore,
      selectedScopeKey,
      setSelectedScopeKey,
      setSubagentsTab,
      subagentsService,
      targetWorkspaceIdentity,
      targetWorkspacePath,
    ],
  );

  const handleDelete = useCallback(
    async (agent: AgentSummary) => {
      if (!isEditableUserAgent(agent)) {
        return;
      }
      const restoresBuiltIn = isBuiltInSpecialistRoleName(agent.name);
      const confirmed = await confirmDialog({
        title: intl.formatMessage({
          id: restoresBuiltIn
            ? "settings.subagents.roleTeam.restoreBuiltInConfirmTitle"
            : "settings.subagents.delete.title",
        }),
        description: intl.formatMessage(
          {
            id: restoresBuiltIn
              ? "settings.subagents.roleTeam.restoreBuiltInConfirmDescription"
              : "settings.subagents.delete.description",
          },
          { name: agent.name },
        ),
        confirmLabel: intl.formatMessage({
          id: restoresBuiltIn ? "settings.subagents.roleTeam.restoreBuiltIn" : "common.delete",
        }),
      });
      if (!confirmed) {
        return;
      }
      setOperatingAgentId(agent.id);
      try {
        await subagentsService.deleteAgent({
          agentId: agent.id,
          filePath: agent.path,
          scope: agent.scope === "workspace" ? "workspace" : "user",
          workspacePath:
            agent.projectPath ?? (agent.scope === "workspace" ? targetWorkspacePath : undefined),
        });
        formDirtyRef.current = false;
        setEditingAgent(null);
        setCustomizingTemplate(null);
        setShowForm(false);
        await Promise.all([refresh(), refreshMentionStore(true)]);
      } catch (deleteError) {
        toast(deleteError instanceof Error ? deleteError.message : String(deleteError));
      } finally {
        setOperatingAgentId(null);
      }
    },
    [confirmDialog, intl, refresh, refreshMentionStore, subagentsService, targetWorkspacePath],
  );

  const handleToggle = useCallback(
    async (agent: AgentSummary, enabled: boolean) => {
      if (!supportsEnabledToggle(agent)) {
        return;
      }
      setOperatingAgentId(agent.id);
      try {
        await subagentsService.setEnabled({
          agentId: agent.id,
          enabled,
        });
        await Promise.all([refresh(), refreshMentionStore()]);
      } catch (toggleError) {
        toast(toggleError instanceof Error ? toggleError.message : String(toggleError));
      } finally {
        setOperatingAgentId(null);
      }
    },
    [refresh, refreshMentionStore, subagentsService],
  );

  const handleModelOverrideChange = useCallback(
    async (agent: AgentSummary, config: { model?: string; thoughtLevel?: string }) => {
      const agentName = getBuiltInSubagentName(agent);
      if (!agentName && agent.source !== "plugin") {
        return;
      }
      setOperatingAgentId(agent.id);
      try {
        const modelSelection = toSubagentModelSelection(
          config.model,
          config.thoughtLevel,
          agent.modelSelectionOverride,
        );
        if (agentName) {
          await subagentsService.setBuiltInModelOverride({ agentName, modelSelection });
        } else {
          // 稳定 ID 不含插件版本；升级换目录后继续读取同一份用户 Selection 覆盖。
          await subagentsService.setPluginAgentModelOverride({ agentId: agent.id, modelSelection });
        }
      } catch (changeError) {
        toast(changeError instanceof Error ? changeError.message : String(changeError));
        setOperatingAgentId(null);
        throw changeError;
      }
      try {
        await Promise.all([refresh(), refreshMentionStore()]);
      } catch (refreshError) {
        // 持久化成功即为提交点；后续投影刷新失败只能提示，不能让控件回滚磁盘状态。
        toast(refreshError instanceof Error ? refreshError.message : String(refreshError));
      } finally {
        setOperatingAgentId(null);
      }
    },
    [refresh, refreshMentionStore, subagentsService],
  );

  const handleWorkflowRoleModelChange = useCallback(
    async (role: WorkflowActorRole, modelSelection: ModelSelection | undefined) => {
      try {
        await subagentsService.setWorkflowRoleModelOverride({ role, modelSelection });
        await refresh();
      } catch (changeError) {
        toast(changeError instanceof Error ? changeError.message : String(changeError));
        throw changeError;
      }
    },
    [refresh, subagentsService],
  );

  const handleEdit = useCallback(
    (agent: AgentSummary) => {
      if (!isEditableUserAgent(agent)) {
        return;
      }
      formDirtyRef.current = false;
      setDraftScopeKey(selectedScopeKey);
      setCustomizingTemplate(null);
      setEditingAgent(agent);
      setShowForm(false);
    },
    [selectedScopeKey],
  );

  const canManageUserAgents =
    activeScope === "workspace"
      ? Boolean(targetWorkspacePath)
      : capability?.userScopeAvailable === true;

  const handleCustomizeBuiltIn = useCallback(
    (agent: AgentSummary) => {
      if (!canManageUserAgents) return;
      formDirtyRef.current = false;
      setDraftScopeKey(selectedScopeKey);
      setEditingAgent(null);
      setCustomizingTemplate(agent);
      setShowForm(true);
    },
    [canManageUserAgents, selectedScopeKey],
  );

  const handleAddNew = useCallback(() => {
    if (!canManageUserAgents) {
      return;
    }
    formDirtyRef.current = false;
    setDraftScopeKey(selectedScopeKey);
    setEditingAgent(null);
    setCustomizingTemplate(null);
    setShowForm(true);
  }, [canManageUserAgents, selectedScopeKey]);

  const handleCancelForm = useCallback(() => {
    formDirtyRef.current = false;
    setEditingAgent(null);
    setCustomizingTemplate(null);
    setShowForm(false);
  }, []);

  const handleRequestCloseForm = useCallback(async () => {
    if (saving) return;
    if (formDirtyRef.current) {
      const confirmed = await confirmDialog({
        title: intl.formatMessage({ id: "settings.subagents.form.discardChangesTitle" }),
        description: intl.formatMessage({
          id: "settings.subagents.form.discardChangesDescription",
        }),
        confirmLabel: intl.formatMessage({ id: "settings.subagents.form.discardChangesConfirm" }),
      });
      if (!confirmed) return;
    }
    handleCancelForm();
  }, [confirmDialog, handleCancelForm, intl, saving]);

  const filteredAgents = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return agents.filter((agent) => {
      if (activeScope === "user") {
        if (agent.scope === "workspace") return false;
      } else {
        if (isBuiltInAgent(agent) || agent.scope !== "workspace") return false;
        if (agent.source === "plugin" && agent.projectPath !== targetWorkspacePath) return false;
        if (
          agent.source !== "plugin" &&
          agent.projectPath &&
          agent.projectPath !== targetWorkspacePath
        )
          return false;
      }
      if (!normalizedQuery) return true;
      const haystack = [
        agent.name,
        agent.description,
        agent.modelSelection
          ? `${agent.modelSelection.providerId}/${agent.modelSelection.modelId}`
          : undefined,
        agent.path,
        agent.scope,
        agent.source,
        agent.tools?.join(" "),
        agent.disallowedTools?.join(" "),
        agent.skills?.join(" "),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [activeScope, agents, query, targetWorkspacePath]);

  const groupedAgents = useMemo(() => groupAgentsByScope(filteredAgents), [filteredAgents]);
  const pluginGroups = useMemo(
    () => groupPluginAgentsById(groupedAgents.plugin),
    [groupedAgents.plugin],
  );
  const pluginListingById = useMemo(
    () => new Map(availablePlugins.map((plugin) => [plugin.id, plugin.listing])),
    [availablePlugins],
  );
  const pluginIconItemById = useMemo(
    () =>
      new Map(
        plugins.map((plugin) => [
          plugin.id,
          { name: plugin.name, listing: pluginListingById.get(plugin.id) },
        ]),
      ),
    [pluginListingById, plugins],
  );
  const filteredAgentCount =
    groupedAgents.user.length + groupedAgents.plugin.length + groupedAgents.builtIn.length;
  const currentEditingAgent = useMemo(() => {
    if (!editingAgent) {
      return null;
    }
    return agents.find((agent) => agent.id === editingAgent.id) ?? editingAgent;
  }, [agents, editingAgent]);
  const matchingWorkflowRoleCount = useMemo(() => {
    if (activeScope !== "user") return 0;
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return WORKFLOW_ACTOR_ROLES.length;
    return WORKFLOW_ACTOR_ROLES.filter((role) => {
      const name = intl.formatMessage({ id: `settings.subagents.workflowRole.${role}.name` });
      const desc = intl.formatMessage({
        id: `settings.subagents.workflowRole.${role}.description`,
      });
      const sel = workflowRoleOverrides[role];
      const model = sel ? `${sel.providerId}/${sel.modelId}` : "";
      return `${role} ${name} ${desc} ${model}`.toLowerCase().includes(normalizedQuery);
    }).length;
  }, [activeScope, intl, query, workflowRoleOverrides]);
  const hasMatchingWorkflowRole = matchingWorkflowRoleCount > 0;
  const headerTotalCount =
    filteredAgentCount + (query.trim() && activeScope === "user" ? matchingWorkflowRoleCount : 0);
  const existingCustomNamesForModal = useMemo(() => {
    const names = new Set<string>();
    const draftProject = localProjects.find((project) => project.key === draftScopeKey);
    const targetScope = currentEditingAgent
      ? currentEditingAgent.scope
      : draftProject
        ? "workspace"
        : "user";
    for (const agent of agents) {
      if (agent.source !== "user" || agent.scope !== targetScope) continue;
      if (currentEditingAgent && agent.id === currentEditingAgent.id) continue;
      names.add(agent.name.trim().toLowerCase());
    }
    return names;
  }, [agents, currentEditingAgent, draftScopeKey, localProjects]);
  const isFormDialogOpen = canManageUserAgents && (showForm || currentEditingAgent !== null);
  const dialogTitleId = currentEditingAgent
    ? "settings.subagents.editRoleTitle"
    : customizingTemplate
      ? "settings.subagents.customizeRoleTitle"
      : "settings.subagents.createRoleTitle";
  const dialogDescriptionId = currentEditingAgent
    ? "settings.subagents.editRoleDescription"
    : customizingTemplate
      ? "settings.subagents.customizeRoleDescription"
      : "settings.subagents.createRoleDescription";

  const handleMutatePlan = useCallback(
    async (change: ModelPlanMutation) => {
      await subagentsService.mutateModelPlan(change);
      await currentRefresh.current();
      broadcastSubagentsChanged(broadcastService, targetWorkspaceIdentity);
    },
    [broadcastService, subagentsService, targetWorkspaceIdentity],
  );

  const handleInheritParentChange = useCallback(
    async (agent: AgentSummary, enabled: boolean) => {
      await handleMutatePlan({ type: "inherit", agentId: agent.id, enabled });
    },
    [handleMutatePlan],
  );

  const globalDefaultPlan = useMemo(() => {
    const plans = teamData?.plans;
    if (!plans?.defaultId) return undefined;
    return plans.plans.find((plan) => plan.id === plans.defaultId);
  }, [teamData?.plans]);

  const allProjectTeamCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const map = teamData?.projectRoleTeams ?? {};
    for (const [projectPath, teamIds] of Object.entries(map)) {
      counts.set(projectPath, teamIds.length);
    }
    if (teamData?.path && teamData.selected.length > 0 && !counts.has(teamData.path)) {
      counts.set(teamData.path, teamData.selected.length);
    }
    return counts;
  }, [teamData?.path, teamData?.projectRoleTeams, teamData?.selected.length]);

  const teamUsageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const map = teamData?.projectRoleTeams ?? {};
    for (const teamIds of Object.values(map)) {
      for (const teamId of teamIds) {
        counts.set(teamId, (counts.get(teamId) ?? 0) + 1);
      }
    }
    return counts;
  }, [teamData?.projectRoleTeams]);

  const modelReasoningLevels = useMemo(
    () =>
      modelSelectionView?.providers.flatMap((provider) =>
        provider.models.flatMap((model) => model.config.optionSpecs.reasoningLevel.values),
      ),
    [modelSelectionView],
  );

  const renderAgentList = (items: AgentSummary[]) => (
    <div className="overflow-hidden rounded-xl border border-card-border bg-card">
      {items.map((agent, index) => {
        const defaultRule =
          activeTopTab === "roles" && globalDefaultPlan
            ? globalDefaultPlan.roleRules?.[agent.id]
            : undefined;
        const planRuleBadge =
          defaultRule && globalDefaultPlan
            ? formatPlanRuleBadgeText(defaultRule, globalDefaultPlan, planChoices, intl)
            : undefined;
        const inheritParentActive = Boolean(teamData?.plans?.inherit[agent.id]);
        return (
          <div key={agent.id}>
            {index > 0 ? <div className="h-px bg-border/70" aria-hidden="true" /> : null}
            <AgentListRow
              agent={agent}
              pluginIconItem={
                agent.pluginId
                  ? pluginIconItemById.get(agent.pluginId)
                  : agent.pluginName
                    ? {
                        name: agent.pluginName,
                        listing: resolveUniquePluginListingByName(
                          availablePlugins,
                          agent.pluginName,
                        ),
                      }
                    : undefined
              }
              isOperating={operatingAgentId === agent.id || refreshing}
              modelSelectGroups={subagentModelSelectGroups}
              planRuleBadge={planRuleBadge}
              inheritParentActive={inheritParentActive}
              modelOverrideControl={
                supportsModelOverride(agent) ? (
                  <SubagentModelOverrideControl
                    agent={agent}
                    disabled={operatingAgentId === agent.id || refreshing}
                    modelGroups={chatModelSelectGroups}
                    modelSelectionView={modelSelectionView}
                    modelSelectionLoading={modelSelectionLoading}
                    inheritParentActive={inheritParentActive}
                    onModelOverrideChange={handleModelOverrideChange}
                    onInheritParentChange={teamData?.plans ? handleInheritParentChange : undefined}
                  />
                ) : undefined
              }
              onCustomizeBuiltIn={canManageUserAgents ? handleCustomizeBuiltIn : undefined}
              onDelete={handleDelete}
              onEdit={handleEdit}
              onToggle={handleToggle}
            />
          </div>
        );
      })}
    </div>
  );

  const handleTopTabChange = (nextTab: SubagentsTopTab) => {
    setSubagentsTab(nextTab);
    if (nextTab === "projects") {
      setQuery("");
      const nextProjectKey = lastProjectKey || localProjects[0]?.key || "user";
      setSelectedScopeKey(nextProjectKey);
    } else {
      if (selectedScopeKey !== "user") {
        setLastProjectKey(selectedScopeKey);
      }
      setSelectedScopeKey("user");
    }
  };

  const handleSelectProject = (projectKey: string) => {
    setLastProjectKey(projectKey);
    setSelectedScopeKey(projectKey);
  };

  const renderPluginGroupTitle = (pluginId: string, items: AgentSummary[]) =>
    resolvePluginDisplayName(
      {
        name: items[0]?.pluginName ?? pluginId,
        listing:
          (items[0]?.pluginId ? pluginListingById.get(items[0].pluginId) : undefined) ??
          resolveUniquePluginListingByName(availablePlugins, items[0]?.pluginName ?? pluginId),
      },
      locale,
    );

  const hasSearchResultEmpty =
    activeTopTab === "roles" &&
    Boolean(query.trim()) &&
    filteredAgentCount === 0 &&
    !hasMatchingWorkflowRole;
  return (
    <div className="space-y-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <SettingsSegmentedTabs
          variant="bar"
          value={activeTopTab}
          onValueChange={handleTopTabChange}
          ariaLabel={intl.formatMessage({ id: "settings.subagents.title" })}
          items={[
            {
              value: "projects",
              label: intl.formatMessage({ id: "settings.subagents.topTab.projects" }),
              count: localProjects.length,
              testId: "subagents-top-tab-projects",
            },
            {
              value: "roles",
              label: intl.formatMessage({ id: "settings.subagents.topTab.roles" }),
              count: activeTopTab === "roles" ? headerTotalCount : undefined,
              testId: "subagents-top-tab-roles",
            },
            {
              value: "teams",
              label: intl.formatMessage({ id: "settings.subagents.topTab.teams" }),
              count: teamData?.teams.length,
              testId: "subagents-top-tab-teams",
            },
          ]}
        />
        {activeTopTab === "roles" ? (
          <SettingsSearchInput
            containerClassName="w-full sm:w-64"
            clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
            value={query}
            onClear={() => setQuery("")}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={intl.formatMessage({
              id: "settings.subagents.searchPlaceholder",
            })}
          />
        ) : null}
      </div>

      {error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
          {error}
        </div>
      ) : null}

      {modelSelectionRead.state.status === "error" ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
          <span>{intl.formatMessage({ id: "settings.subagents.modelLoadFailed" })}</span>
          <Button type="button" variant="ghost" size="sm" onClick={modelSelectionRead.reload}>
            {intl.formatMessage({ id: "common.retry" })}
          </Button>
        </div>
      ) : null}

      {capability && !capability.userScopeAvailable ? (
        <div className="rounded-lg border border-border bg-surface px-3 py-2 text-ui-base text-foreground-subtle">
          {intl.formatMessage({
            id: "settings.subagents.userScopeDesktopOnly",
          })}
        </div>
      ) : null}

      {loading ? (
        <PluginLoadingState label={intl.formatMessage({ id: "common.loading" })} />
      ) : activeTopTab === "projects" ? (
        <SubagentsProjectConfigView
          projects={localProjects}
          selectedProject={selectedProject}
          onSelectProject={handleSelectProject}
          teamData={teamData}
          switchingProject={Boolean(
            selectedProject && teamData && teamData.path !== selectedProject.workspacePath,
          )}
          allProjectTeamCounts={allProjectTeamCounts}
          agents={agents}
          workspaceOnlyAgents={groupedAgents.user}
          pluginWorkspaceGroups={pluginGroups}
          choices={planChoices}
          levels={modelReasoningLevels}
          navigation={navigation}
          renderAgentList={renderAgentList}
          renderPluginGroupTitle={renderPluginGroupTitle}
          onMutatePlan={handleMutatePlan}
          onMutateTeam={async (params) => {
            await subagentsService.mutateRoleTeam(params);
            // 保存期间可能已切换项目，刷新当前作用域，防止旧请求覆盖新团队。
            await Promise.all([currentRefresh.current(), refreshMentionStore(true)]);
          }}
          onAddProjectRole={handleAddNew}
        />
      ) : activeTopTab === "teams" ? (
        teamData ? (
          <RoleTeamManager
            key="teams-manage"
            workspacePath=""
            agents={agents}
            teams={teamData.teams}
            selected={[]}
            teamUsageCounts={teamUsageCounts}
            onChange={async (params) => {
              await subagentsService.mutateRoleTeam(params);
              await Promise.all([currentRefresh.current(), refreshMentionStore(true)]);
            }}
          />
        ) : null
      ) : hasSearchResultEmpty ? (
        <PluginSearchEmptyState label={intl.formatMessage({ id: "settings.subagents.empty" })} />
      ) : (
        <div className="space-y-5">
          {!query.trim() ? (
            <RoleTeamToolbar
              activeScope="user"
              workspacePath=""
              userScopeAvailable={capability?.userScopeAvailable === true}
              agents={agents}
              autoRoleDelegation={autoRoleDelegation}
              subagentsService={subagentsService}
              onChanged={async (reason) => {
                if (reason === "roles") {
                  setSelectedCategoryTab("custom");
                }
                await Promise.all([refresh(), refreshMentionStore(reason === "delegation")]);
              }}
            />
          ) : null}
          {!query.trim() && teamData?.plans ? (
            <PlanBinding
              key="plans-global"
              navigation={navigation}
              state={teamData.plans}
              teams={teamData.teams}
              selected={[]}
              agents={agents}
              workspacePath=""
              levels={modelReasoningLevels}
              choices={planChoices}
              onChange={handleMutatePlan}
            />
          ) : null}
          <SubagentsCategoryView
            activeScope="user"
            query={query}
            selectedTab={selectedCategoryTab}
            onSelectTab={setSelectedCategoryTab}
            userAgents={groupedAgents.user}
            builtInAgents={groupedAgents.builtIn}
            pluginGroups={pluginGroups}
            renderAgentList={renderAgentList}
            renderPluginGroupTitle={renderPluginGroupTitle}
            canManageUserAgents={canManageUserAgents}
            refreshing={refreshing}
            onRefresh={() => void Promise.all([refresh(), refreshMentionStore()])}
            onAddNew={handleAddNew}
            chatModelSelectGroups={chatModelSelectGroups}
            modelSelectionLoading={modelSelectionLoading}
            modelSelectionView={modelSelectionView ?? null}
            workflowRoleOverrides={workflowRoleOverrides}
            onWorkflowRoleModelChange={handleWorkflowRoleModelChange}
          />
        </div>
      )}

      <Dialog
        open={isFormDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            void handleRequestCloseForm();
          }
        }}
      >
        <DialogContent
          className="flex max-h-[88dvh] max-w-3xl flex-col overflow-hidden"
          data-testid="subagent-editor-dialog"
        >
          <DialogHeader>
            <DialogTitle>{intl.formatMessage({ id: dialogTitleId })}</DialogTitle>
            <DialogDescription>{intl.formatMessage({ id: dialogDescriptionId })}</DialogDescription>
          </DialogHeader>
          {isFormDialogOpen ? (
            <SubagentForm
              initial={currentEditingAgent ?? customizingTemplate ?? undefined}
              existingCustomNames={existingCustomNamesForModal}
              includeUserScope={capability?.userScopeAvailable === true}
              lockScope={Boolean(currentEditingAgent)}
              modelSelectionView={modelSelectionView}
              modelSelectionLoading={modelSelectionLoading}
              modelSelectGroups={subagentModelSelectGroups}
              onManageModels={() => {
                handleCancelForm();
                onManageModels();
              }}
              onDirtyChange={(dirty) => {
                formDirtyRef.current = dirty;
              }}
              footerLeft={
                currentEditingAgent ? (
                  <Button
                    type="button"
                    variant="link"
                    size="lg"
                    className="px-0 text-destructive hover:text-destructive"
                    onClick={() => void handleDelete(currentEditingAgent)}
                    disabled={saving}
                  >
                    {isBuiltInSpecialistRoleName(currentEditingAgent.name) ? (
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                    ) : (
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    )}
                    {intl.formatMessage({
                      id: isBuiltInSpecialistRoleName(currentEditingAgent.name)
                        ? "settings.subagents.roleTeam.restoreBuiltIn"
                        : "common.delete",
                    })}
                  </Button>
                ) : null
              }
              onCancel={() => void handleRequestCloseForm()}
              saving={saving}
              onSave={handleSave}
              scopeKey={draftScopeKey}
              workspaceOptions={localProjects.map((project) => ({
                key: project.key,
                label: project.label,
              }))}
              onScopeKeyChange={setDraftScopeKey}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
