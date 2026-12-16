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
  TID_SUBAGENT_BUILT_IN_MODEL_TRIGGER,
  LCODE_AGENT_PROVIDER,
  WORKFLOW_ACTOR_ROLES,
  testId,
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
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { RadioGroup, RadioGroupItem } from "@/components/controls/RadioGroup.js";
import { RoleTeamManager } from "./RoleTeamManager.js";
import { ModelPlansPage } from "../model-plans/ModelPlansPage.js";
import {
  usePlanNavigation,
  type PlanNavigation,
  type PlanSection,
} from "../model-plans/usePlanNavigation.js";
import { PlanBinding } from "../model-plans/PlanBinding.js";
import type { ModelPlanState, RoleTeam } from "@lcode/shared";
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
import { isWorkspaceTab, type WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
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
  resolvedSubagentThoughtLevel,
  supportsEnabledToggle,
  supportsModelOverride,
  toPersistedModel,
  toSubagentModelSelection,
  toSubagentModelValue,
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
}: {
  section: PlanSection;
  navigate: (section: PlanSection | "modelProvider") => void;
}) {
  const navigation = usePlanNavigation(section, navigate);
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

/** 内置与插件 subagent 共用的行内 model / effort 覆盖控件，即改即存。 */
function SubagentModelOverrideControl({
  agent,
  disabled,
  modelGroups,
  modelSelectionView,
  modelSelectionLoading,
  onModelOverrideChange,
}: {
  agent: AgentSummary;
  disabled: boolean;
  modelGroups: readonly ModelSelectGroup[];
  modelSelectionView?: ModelSelectionView | null;
  modelSelectionLoading: boolean;
  onModelOverrideChange: (
    agent: AgentSummary,
    config: { model?: string; thoughtLevel?: string },
  ) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const [pending, setPending] = useState(false);
  const [config, setConfig] = useState<{
    model?: string;
    thoughtLevel?: string;
  }>(() => ({
    model: agent.modelSelectionOverride
      ? toSubagentModelValue(agent.modelSelectionOverride)
      : undefined,
    thoughtLevel: agent.modelSelectionOverride?.options?.reasoningLevel,
  }));
  const defaultLabel = intl.formatMessage({
    id: "settings.plans.auto",
  });
  const selectModelLabel = intl.formatMessage({
    id: "settings.subagents.model.select",
  });
  const value = config.model ?? INHERIT_MODEL_VALUE;
  const modelAvailable = isSubagentModelAvailable(modelGroups, value, modelSelectionLoading);
  const thoughtLevelState = resolveSubagentThoughtOptionState({
    model: value,
    modelAvailable,
    modelSelectionView,
    modelSelectionLoading,
    thoughtLevel: config.thoughtLevel,
  });
  const thoughtLevelInvalid = Boolean(
    config.thoughtLevel &&
    modelAvailable &&
    !isSubagentThoughtLevelAvailable(thoughtLevelState, config.thoughtLevel),
  );
  // Coding Plan 连接切换后，Builtin 的旧模型可能不再属于当前候选；仅隐藏 reasoning
  // 会让用户误以为模型仍有效，因此触发器改用“选择模型”提示，候选列表仍只展示当前连接。
  const triggerLabel =
    value === INHERIT_MODEL_VALUE
      ? defaultLabel
      : !modelAvailable
        ? selectModelLabel
        : resolveSubagentModelLabel({
            inheritLabel: defaultLabel,
            modelGroups,
            model: value,
          });
  useEffect(() => {
    setConfig({
      model: agent.modelSelectionOverride
        ? toSubagentModelValue(agent.modelSelectionOverride)
        : undefined,
      thoughtLevel: agent.modelSelectionOverride?.options?.reasoningLevel,
    });
  }, [agent.modelSelectionOverride]);

  const persistConfig = useCallback(
    async (nextConfig: { model?: string; thoughtLevel?: string }) => {
      if (pending) {
        return;
      }
      const previousConfig = config;
      setConfig(nextConfig);
      setPending(true);
      try {
        let selectedConfig = nextConfig;
        if (nextConfig.model && nextConfig.model !== config.model) {
          const selection = toSubagentModelSelection(nextConfig.model, nextConfig.thoughtLevel);
          const chosen = selection;
          if (!chosen) {
            setConfig(previousConfig);
            return;
          }
          selectedConfig = {
            model: toSubagentModelValue(chosen),
            thoughtLevel: chosen.options?.reasoningLevel,
          };
        }
        await onModelOverrideChange(agent, selectedConfig);
        setConfig(selectedConfig);
      } catch {
        setConfig(previousConfig);
      } finally {
        setPending(false);
      }
    },
    [agent, config, onModelOverrideChange, pending],
  );
  const handleValueChange = useCallback(
    (nextValue: string) => {
      const nextModel = nextValue === INHERIT_MODEL_VALUE ? undefined : nextValue;
      if (nextModel === config.model) {
        return;
      }
      const nextModelAvailable = isSubagentModelAvailable(
        modelGroups,
        nextValue,
        modelSelectionLoading,
      );
      const nextThoughtState = resolveSubagentThoughtOptionState({
        model: nextValue,
        modelAvailable: nextModelAvailable,
        modelSelectionView,
        modelSelectionLoading,
        thoughtLevel:
          nextModel && modelSelectionView
            ? completeNewModelSelection(modelSelectionView, parseModelPickerValue(nextModel))
                ?.options?.reasoningLevel
            : undefined,
      });
      // 控件会展示 Registry 的正常默认档位，持久化必须保存同一个值，
      // 不能让界面有值而执行 Selection 缺少 reasoningLevel。
      void persistConfig({
        model: nextModel,
        thoughtLevel: resolvedSubagentThoughtLevel(nextThoughtState),
      });
    },
    [config.model, modelGroups, modelSelectionLoading, modelSelectionView, persistConfig],
  );
  const footerActions = useMemo<ModelSelectFooterAction[]>(
    () => [
      {
        key: "subagent-model:built-in-default",
        label: defaultLabel,
        onSelect: () => handleValueChange(INHERIT_MODEL_VALUE),
        selected: value === INHERIT_MODEL_VALUE,
      },
    ],
    [defaultLabel, handleValueChange, value],
  );

  return (
    <div className="flex min-w-0 max-w-full flex-col items-end gap-1">
      <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
        <span
          data-testid={testId(TID_SUBAGENT_BUILT_IN_MODEL_TRIGGER, agent.name)}
          data-model-current-value={value}
          className="inline-flex min-w-0"
        >
          <ModelConfigSelect
            modelGroups={modelGroups}
            normalizedValue={value}
            triggerLabel={triggerLabel}
            showManageModelsAction={false}
            lockReasonMessage=""
            isItemLocked={MODEL_ITEM_NEVER_LOCKED}
            onValueChange={handleValueChange}
            footerActions={footerActions}
            manageModelsLabel={intl.formatMessage({
              id: "chat.toolbar.model.manageModels",
            })}
            contentSide="top"
            contentAlign="end"
            focusSelectorOnClose={null}
            labelVisibilityClassName="inline-flex min-w-0"
            triggerClassName="h-8 min-w-28 max-w-52 justify-between rounded-lg border border-input-border bg-input px-3 py-1.5 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused"
            triggerLabelClassName="inline-flex min-w-0 truncate text-left"
            disabled={disabled || pending}
          />
        </span>
        <SubagentReasoningField
          intl={intl}
          state={thoughtLevelState}
          disabled={disabled || pending}
          labelVisibilityClassName="hidden sm:inline-flex"
          onValueCommit={(thoughtLevel) => {
            if (thoughtLevel === config.thoughtLevel) {
              return;
            }
            void persistConfig({ model: config.model, thoughtLevel });
          }}
        />
        {value !== INHERIT_MODEL_VALUE ? (
          <TooltipButton
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={disabled || pending}
            onClick={() => handleValueChange(INHERIT_MODEL_VALUE)}
            hint={intl.formatMessage({ id: "settings.subagents.model.resetDefault" })}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
          </TooltipButton>
        ) : null}
      </div>
      {thoughtLevelInvalid ? (
        <span className="text-ui-sm text-destructive">
          {intl.formatMessage({
            id: "settings.subagents.form.validation.thoughtLevelUnavailable",
          })}
        </span>
      ) : null}
    </div>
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
  workspaceTabs,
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
  workspaceTabs: WorkspaceTabState[];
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
              workspaceTabs={workspaceTabs}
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
    selected: string[];
  }>();
  const [workflowRoleOverrides, setWorkflowRoleOverrides] =
    useState<WorkflowRoleModelSelectionOverrides>({});
  const [autoRoleDelegation, setAutoRoleDelegation] = useState(true);
  const [capability, setCapability] = useState<AgentsCapability | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentSummary | null>(null);
  const [customizingTemplate, setCustomizingTemplate] = useState<AgentSummary | null>(null);
  const [saving, setSaving] = useState(false);
  const [operatingAgentId, setOperatingAgentId] = useState<string | null>(null);
  const { scopeKey: selectedScopeKey, setScopeKey: setSelectedScopeKey } = navigation;
  const [draftScopeKey, setDraftScopeKey] = useState("user");
  const [selectedCategoryTab, setSelectedCategoryTab] = useState<SubagentsCategoryTab | null>(null);
  const formDirtyRef = useRef(false);
  const selectedWorkspace = workspaceTabs.find(
    (tab) => getPluginWorkspaceKey(tab) === selectedScopeKey,
  );
  // 方案管理期间项目可能已关闭，避免返回后保留无效的项目选项。
  useEffect(() => {
    if (!selectedWorkspace && selectedScopeKey !== "user") setSelectedScopeKey("user");
  }, [selectedWorkspace, selectedScopeKey, setSelectedScopeKey]);
  const targetWorkspacePath = selectedWorkspace?.workspacePath ?? "";
  const targetWorkspaceIdentity = undefined;
  const { broadcastService, pluginManagementService, subagentsService } = localHostServices;
  const activeScope = selectedWorkspace ? "workspace" : "user";
  const latestRequestIdRef = useRef(0);
  const pluginInventoryWorkspacePath = targetWorkspacePath || workspaceTabs[0]?.workspacePath;
  const chatModelSelectGroups = useMemo(() => {
    if (!modelSelectionView) return [];
    return buildRegistryModelSelectGroups(LCODE_AGENT_PROVIDER, modelSelectionView, {
      apiKeyLabel: intl.formatMessage({
        id: "settings.modelProvider.apiKey",
      }),
    });
  }, [intl, modelSelectionView]);
  const subagentModelSelectGroups = chatModelSelectGroups;
  const loadAgents = useCallback(
    async (showBlockingLoading: boolean) => {
      setLoading(showBlockingLoading);
      setRefreshing(!showBlockingLoading);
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
                selected: result.selectedTeamIds ?? [],
              }
            : undefined,
        );
        setWorkflowRoleOverrides(result.workflowRoleModelOverrides ?? {});
        setAutoRoleDelegation(result.autoRoleDelegation !== false);
        setCapability(result.capability);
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

  useEffect(() => {
    void loadAgents(true);
  }, [loadAgents]);

  useEffect(() => {
    if (!pluginInventoryWorkspacePath) return;
    let active = true;
    // 冷启动 seed 晚于文件首读，旧用户页又跳过 inventory 初始化，导致插件直到重进才出现。
    // 复用已有初始化完成事件刷新只读资源，不阻塞用户列表、不轮询，也不把项目配置带入用户页。
    void (async () => {
      try {
        await initializePlugins({
          workspacePath: pluginInventoryWorkspacePath,
          workspaceIdentity: targetWorkspaceIdentity,
          configScope: activeScope === "user" ? "user" : undefined,
          pluginService: pluginManagementService,
        });
        if (active) await loadAgents(false);
      } catch (initializationError) {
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
    loadAgents,
    pluginInventoryWorkspacePath,
    pluginManagementService,
    targetWorkspaceIdentity,
  ]);

  const refresh = useCallback(async () => {
    await loadAgents(false);
  }, [loadAgents]);

  const currentRefresh = useRef(refresh);
  useEffect(() => {
    currentRefresh.current = refresh;
  }, [refresh]);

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
          const draftWorkspace = workspaceTabs.find(
            (tab) => getPluginWorkspaceKey(tab) === draftScopeKey,
          );
          const createScope = draftWorkspace ? "workspace" : "user";
          await subagentsService.createAgent({
            config,
            provider: LCODE_AGENT_PROVIDER,
            scope: createScope,
            workspacePath: draftWorkspace?.workspacePath ?? targetWorkspacePath ?? undefined,
            workspaceIdentity: targetWorkspaceIdentity,
          });
          if (draftScopeKey !== selectedScopeKey) {
            setSelectedScopeKey(draftScopeKey);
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
      refresh,
      refreshMentionStore,
      selectedScopeKey,
      subagentsService,
      targetWorkspaceIdentity,
      targetWorkspacePath,
      workspaceTabs,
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
    const draftWorkspace = workspaceTabs.find(
      (tab) => getPluginWorkspaceKey(tab) === draftScopeKey,
    );
    const targetScope = currentEditingAgent
      ? currentEditingAgent.scope
      : draftWorkspace
        ? "workspace"
        : "user";
    for (const agent of agents) {
      if (agent.source !== "user" || agent.scope !== targetScope) continue;
      if (currentEditingAgent && agent.id === currentEditingAgent.id) continue;
      names.add(agent.name.trim().toLowerCase());
    }
    return names;
  }, [agents, currentEditingAgent, draftScopeKey, workspaceTabs]);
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

  const renderAgentList = (items: AgentSummary[]) => (
    <div className="overflow-hidden rounded-xl border border-card-border bg-card">
      {items.map((agent, index) => (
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
                      listing: resolveUniquePluginListingByName(availablePlugins, agent.pluginName),
                    }
                  : undefined
            }
            isOperating={operatingAgentId === agent.id || refreshing}
            modelSelectGroups={subagentModelSelectGroups}
            modelOverrideControl={
              supportsModelOverride(agent) ? (
                <SubagentModelOverrideControl
                  agent={agent}
                  disabled={operatingAgentId === agent.id || refreshing}
                  modelGroups={chatModelSelectGroups}
                  modelSelectionView={modelSelectionView}
                  modelSelectionLoading={modelSelectionLoading}
                  onModelOverrideChange={handleModelOverrideChange}
                />
              ) : undefined
            }
            onCustomizeBuiltIn={canManageUserAgents ? handleCustomizeBuiltIn : undefined}
            onDelete={handleDelete}
            onEdit={handleEdit}
            onToggle={handleToggle}
          />
        </div>
      ))}
    </div>
  );

  const hasSearchResultEmpty =
    Boolean(query.trim()) && filteredAgentCount === 0 && !hasMatchingWorkflowRole;
  return (
    <div className="space-y-6">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <PluginScopeMenu
            align="start"
            selectedScopeKey={selectedScopeKey}
            workspaceTabs={workspaceTabs}
            onScopeKeyChange={setSelectedScopeKey}
          />
          <div className="hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
          <div className="flex h-7 items-center gap-1 px-3 text-ui-base font-medium text-foreground">
            <span>{intl.formatMessage({ id: "settings.subagents.title" })}</span>
            <span className="text-ui-sm text-foreground-subtle">{headerTotalCount}</span>
          </div>
        </div>
        <SettingsSearchInput
          containerClassName="w-full sm:ml-auto sm:w-64"
          clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
          value={query}
          onClear={() => setQuery("")}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={intl.formatMessage({
            id: "settings.subagents.searchPlaceholder",
          })}
        />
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
      ) : hasSearchResultEmpty ? (
        <PluginSearchEmptyState label={intl.formatMessage({ id: "settings.subagents.empty" })} />
      ) : (
        <div className="space-y-6">
          {!query.trim() ? (
            <RoleTeamToolbar
              activeScope={activeScope}
              workspacePath={targetWorkspacePath}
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
          {!query.trim() && teamData?.path === targetWorkspacePath && (
            <>
              {teamData.plans && (
                <PlanBinding
                  key={"plans" + targetWorkspacePath}
                  navigation={navigation}
                  state={teamData.plans}
                  teams={teamData.teams}
                  selected={teamData.selected}
                  agents={agents}
                  workspacePath={targetWorkspacePath}
                  levels={modelSelectionView?.providers.flatMap((provider) =>
                    provider.models.flatMap(
                      (model) => model.config.optionSpecs.reasoningLevel.values,
                    ),
                  )}
                  onChange={async (change) => {
                    await subagentsService.mutateModelPlan(change);
                    await currentRefresh.current();
                  }}
                />
              )}
              <RoleTeamManager
                key={targetWorkspacePath}
                workspacePath={targetWorkspacePath}
                agents={agents}
                teams={teamData.teams}
                selected={teamData.selected}
                onChange={async (params) => {
                  await subagentsService.mutateRoleTeam(params);
                  // 保存期间可能已切换项目，刷新当前作用域，防止旧请求覆盖新团队。
                  await Promise.all([currentRefresh.current(), refreshMentionStore(true)]);
                }}
              />
            </>
          )}
          <SubagentsCategoryView
            activeScope={activeScope}
            query={query}
            selectedTab={selectedCategoryTab}
            onSelectTab={setSelectedCategoryTab}
            userAgents={groupedAgents.user}
            builtInAgents={groupedAgents.builtIn}
            pluginGroups={pluginGroups}
            renderAgentList={renderAgentList}
            renderPluginGroupTitle={(pluginId, items) =>
              resolvePluginDisplayName(
                {
                  name: items[0]?.pluginName ?? pluginId,
                  listing:
                    (items[0]?.pluginId ? pluginListingById.get(items[0].pluginId) : undefined) ??
                    resolveUniquePluginListingByName(
                      availablePlugins,
                      items[0]?.pluginName ?? pluginId,
                    ),
                },
                locale,
              )
            }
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
              workspaceTabs={workspaceTabs}
              onScopeKeyChange={setDraftScopeKey}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
