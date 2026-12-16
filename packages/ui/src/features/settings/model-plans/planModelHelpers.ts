import { pinyin } from "pinyin-pro";
import { completeNewModelSelection } from "@lcode/provider";
import type { ModelSelectionView } from "@lcode/services";
import {
  LCODE_AGENT_PROVIDER,
  type AgentSummary,
  type AppSettings,
  type ModelBilling,
  type ModelPlan,
  type ModelPlanRoleRule,
  type ModelSelection,
  type ProjectDefinition,
  type RoleTeam,
} from "@lcode/shared";
import { defaultRoleTeams, findSpecialistRolePreset } from "@lcode/shared/specialist-role-presets";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import type { ModelSelectGroup } from "@/features/composer/ModelConfigSelect.js";
import { modelSpeedLabelId } from "@/features/composer/toolbar/modelSpeedOptions.js";
import { thoughtLevelLabelId } from "@/features/composer/toolbar/thoughtLevelLabels.js";
import { encodeCustomModelValue } from "@/features/settings/providers/model/lcodeCustomModelValue.js";
import { buildRegistryModelSelectGroups } from "@/features/settings/providers/model/modelSelectionGroups.js";
import type { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import {
  getPluginWorkspaceKey,
  isPluginScopeWorkspaceConnected,
} from "../plugins-mcp/PluginScopeMenu.js";

const PRESET_ROLE_TEAMS = defaultRoleTeams();
const DEFAULT_LOCAL_WORKSPACE_PATH_PATTERN = /[\\/]\.lcode[\\/]workspaces[\\/]default[\\/]?$/iu;
const HAN_SEQUENCE_PATTERN = /\p{Script=Han}+/gu;

export interface PlanChoice {
  label: string;
  selection: ModelSelection;
  reasoningLevel: readonly string[];
  speed: readonly string[];
  providerName?: string;
  displayName?: string;
  billing?: ModelBilling;
  supportsVisionInput?: boolean;
}

export interface LocalSubagentProjectOption {
  key: string;
  workspacePath: string;
  label: string;
  opened: boolean;
  fromHistory: boolean;
  isDefaultWorkspace: boolean;
}

/** 识别内置默认工作区路径（例如 `~/.lcode/workspaces/default`）。 */
export function isDefaultLocalWorkspacePath(workspacePath: string): boolean {
  return DEFAULT_LOCAL_WORKSPACE_PATH_PATTERN.test(workspacePath.trim());
}

/**
 * 生成项目首字母排序键：中文片段转为无声调拼音，英文忽略大小写，
 * 让中英文混合项目名按统一的 A-Z 首字母顺序排列。
 */
function projectInitialSortKey(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(HAN_SEQUENCE_PATTERN, (segment) =>
      pinyin(segment, { toneType: "none", type: "array" }).join(""),
    )
    .toLowerCase();
}

export function isLocalConnectedWorkspaceTab(tab: WorkspaceTabState): boolean {
  return (
    isPluginScopeWorkspaceConnected(tab) &&
    !tab.remoteTarget &&
    !tab.remoteSessionId &&
    !tab.workspaceIdentity
  );
}

/**
 * 汇总本机可配置项目：已打开本地工作区 + 最近项目/本地项目定义 + 已有模型方案或角色团队绑定的历史路径。
 * 默认工作区固定排在首位并使用国际化名称，其余项目按名称首字母升序排列。
 */
export function collectLocalSubagentProjects(params: {
  workspaceTabs: readonly WorkspaceTabState[];
  settings?: AppSettings | null;
  boundPaths?: readonly string[];
  defaultWorkspaceLabel?: string;
}): LocalSubagentProjectOption[] {
  const map = new Map<string, LocalSubagentProjectOption>();
  const defaultLabel = params.defaultWorkspaceLabel?.trim() || "";
  const definitions = (params.settings?.projectDefinitions?.projects ??
    params.settings?.localProjects ??
    []) as ProjectDefinition[];

  const add = (entry: LocalSubagentProjectOption) => {
    const key = entry.key.trim();
    if (!key) return;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        ...entry,
        key,
        label: entry.isDefaultWorkspace && defaultLabel ? defaultLabel : entry.label,
      });
      return;
    }
    const isDefaultWorkspace = existing.isDefaultWorkspace || entry.isDefaultWorkspace;
    map.set(key, {
      ...existing,
      isDefaultWorkspace,
      label:
        isDefaultWorkspace && defaultLabel
          ? defaultLabel
          : entry.opened
            ? entry.label || existing.label
            : existing.label || entry.label,
      opened: existing.opened || entry.opened,
      fromHistory: existing.fromHistory && !entry.opened,
    });
  };

  for (const tab of params.workspaceTabs) {
    if (!isLocalConnectedWorkspaceTab(tab)) continue;
    const key = getPluginWorkspaceKey(tab);
    const isDefaultWorkspace =
      tab.workspacePurpose === "conversation" || isDefaultLocalWorkspacePath(tab.workspacePath);
    const localDef = definitions.find(
      (item) => !item.workspaceIdentity && item.primaryFolderPath === tab.workspacePath,
    );
    add({
      key,
      workspacePath: tab.workspacePath,
      label:
        (isDefaultWorkspace && defaultLabel) ||
        localDef?.name?.trim() ||
        tab.label.trim() ||
        getPathLeaf(tab.workspacePath) ||
        key,
      opened: true,
      fromHistory: false,
      isDefaultWorkspace,
    });
  }

  for (const project of definitions) {
    if (project.archivedAt || project.workspaceIdentity?.trim()) continue;
    const workspacePath = project.primaryFolderPath?.trim();
    if (!workspacePath) continue;
    const isDefaultWorkspace = isDefaultLocalWorkspacePath(workspacePath);
    add({
      key: workspacePath,
      workspacePath,
      label:
        (isDefaultWorkspace && defaultLabel) ||
        project.name?.trim() ||
        getPathLeaf(workspacePath) ||
        workspacePath,
      opened: false,
      fromHistory: false,
      isDefaultWorkspace,
    });
  }

  for (const path of params.settings?.recentProjects ?? []) {
    const workspacePath = path.trim();
    if (!workspacePath) continue;
    const isDefaultWorkspace = isDefaultLocalWorkspacePath(workspacePath);
    add({
      key: workspacePath,
      workspacePath,
      label: (isDefaultWorkspace && defaultLabel) || getPathLeaf(workspacePath) || workspacePath,
      opened: false,
      fromHistory: false,
      isDefaultWorkspace,
    });
  }

  for (const rawPath of params.boundPaths ?? []) {
    const workspacePath = rawPath.trim();
    if (!workspacePath) continue;
    // 跳过远端 identity（本机设置页只管理本地项目；远端项目按各自 Host 隔离）
    if (workspacePath.startsWith("remote:") || workspacePath.startsWith("ssh:")) continue;
    const isDefaultWorkspace = isDefaultLocalWorkspacePath(workspacePath);
    add({
      key: workspacePath,
      workspacePath,
      label: (isDefaultWorkspace && defaultLabel) || getPathLeaf(workspacePath) || workspacePath,
      opened: false,
      fromHistory: true,
      isDefaultWorkspace,
    });
  }

  return [...map.values()].sort((left, right) => {
    if (left.isDefaultWorkspace !== right.isDefaultWorkspace) {
      return left.isDefaultWorkspace ? -1 : 1;
    }
    const keyCompare = projectInitialSortKey(left.label).localeCompare(
      projectInitialSortKey(right.label),
      "en",
      { sensitivity: "base", numeric: true },
    );
    if (keyCompare !== 0) return keyCompare;
    const labelCompare = left.label.localeCompare(right.label, "zh-CN", { numeric: true });
    if (labelCompare !== 0) return labelCompare;
    return left.workspacePath.localeCompare(right.workspacePath);
  });
}

/** 复用 buildRegistryModelSelectGroups 过滤口径，保证模型方案可选列表与聊天/子智能体一致。 */
export function buildPlanChoicesFromView(
  view: ModelSelectionView,
  apiKeyLabel?: string,
): PlanChoice[] {
  const groups = buildRegistryModelSelectGroups(LCODE_AGENT_PROVIDER, view, {
    apiKeyLabel,
  });
  const providerById = new Map(view.providers.map((provider) => [provider.providerId, provider]));
  const choices: PlanChoice[] = [];
  for (const group of groups) {
    const provider = group.providerId ? providerById.get(group.providerId) : undefined;
    if (!provider) continue;
    const modelById = new Map(provider.models.map((model) => [model.modelId, model]));
    for (const item of group.items) {
      const modelId = item.modelId;
      if (!modelId) continue;
      const model = modelById.get(modelId);
      if (!model) continue;
      const selection = completeNewModelSelection(view, {
        providerId: provider.providerId,
        modelId: model.modelId,
      });
      if (!selection) continue;
      const specs = model.config.optionSpecs;
      choices.push({
        selection,
        label: `${group.label} / ${item.name}`,
        providerName: group.label,
        displayName: item.name,
        billing: item.billing,
        supportsVisionInput: item.supportsVisionInput,
        reasoningLevel: specs.reasoningLevel.values,
        speed: specs.speed?.values ?? [],
      });
    }
  }
  return choices;
}

export function buildPlanModelSelectGroups(choices: readonly PlanChoice[]): ModelSelectGroup[] {
  const groups = new Map<string, ModelSelectGroup>();
  for (const choice of choices) {
    const providerId = choice.selection.providerId;
    const modelId = choice.selection.modelId;
    const label = choice.providerName?.trim() || providerId;
    const name = choice.displayName?.trim() || choice.label;
    const value = encodeCustomModelValue(providerId, modelId);
    const existing = groups.get(providerId);
    const item = {
      key: `plan-model:${providerId}:${modelId}`,
      value,
      name,
      modelId,
      ...(choice.billing ? { billing: choice.billing } : {}),
      ...(choice.supportsVisionInput ? { supportsVisionInput: true } : {}),
    };
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(providerId, {
        key: `plan-provider:${providerId}`,
        providerId,
        label,
        items: [item],
      });
    }
  }
  return [...groups.values()];
}

export function findPlanChoice(
  choices: readonly PlanChoice[],
  value: ModelSelection,
): PlanChoice | undefined {
  return choices.find(
    (choice) =>
      choice.selection.modelId === value.modelId &&
      choice.selection.providerId === value.providerId,
  );
}

export function validPlanChoice(choices: readonly PlanChoice[], value: ModelSelection): boolean {
  const choice = findPlanChoice(choices, value);
  return Boolean(
    choice &&
    choice.reasoningLevel.includes(value.options?.reasoningLevel ?? "") &&
    (choice.speed.length
      ? choice.speed.includes(value.options?.speed ?? "")
      : !value.options?.speed),
  );
}

export function formatPlanReasoningLabel(
  intl: ReturnType<typeof useLCodeIntl>["intl"],
  level: string,
): string {
  const labelId = thoughtLevelLabelId(level.trim().toLowerCase());
  return labelId ? intl.formatMessage({ id: labelId }) : level;
}

export function formatPlanSpeedLabel(
  intl: ReturnType<typeof useLCodeIntl>["intl"],
  speed: string,
): string {
  const labelId = modelSpeedLabelId(speed);
  return labelId ? intl.formatMessage({ id: labelId }) : speed;
}

export function formatPlanSelectionDisplay(
  selection: ModelSelection,
  choices: readonly PlanChoice[],
  intl: ReturnType<typeof useLCodeIntl>["intl"],
): {
  providerLabel: string;
  modelLabel: string;
  reasoningLabel?: string;
  speedLabel?: string;
  available: boolean;
  summary: string;
} {
  const choice = findPlanChoice(choices, selection);
  const available = validPlanChoice(choices, selection);
  const providerLabel = choice?.providerName?.trim() || selection.providerId;
  const modelLabel = choice?.displayName?.trim() || selection.modelId;
  const reasoningLabel = selection.options?.reasoningLevel
    ? formatPlanReasoningLabel(intl, selection.options.reasoningLevel)
    : undefined;
  const speedLabel = selection.options?.speed
    ? formatPlanSpeedLabel(intl, selection.options.speed)
    : undefined;
  const meta = [reasoningLabel, speedLabel].filter(Boolean).join(" · ");
  const summary = meta ? `${modelLabel} (${meta})` : modelLabel;
  return { providerLabel, modelLabel, reasoningLabel, speedLabel, available, summary };
}

export function formatPlanRuleBadgeText(
  rule: ModelPlanRoleRule,
  plan: ModelPlan,
  choices: readonly PlanChoice[],
  intl: ReturnType<typeof useLCodeIntl>["intl"],
): string {
  const t = (key: string) => intl.formatMessage({ id: "settings.plans." + key });
  if (rule.mode === "fixed") {
    const info = formatPlanSelectionDisplay(rule.selection, choices, intl);
    return info.modelLabel;
  }
  if (rule.mode === "parent") {
    return rule.reasoningLevel
      ? `${t("parent")} · ${formatPlanReasoningLabel(intl, rule.reasoningLevel)}`
      : t("parent");
  }
  if (rule.mode === "smart") return t("smart");
  const tierModel = formatPlanSelectionDisplay(plan[rule.mode], choices, intl).modelLabel;
  return `${t(rule.mode)} · ${tierModel}`;
}

export function resolvePlanAgentDisplayName(
  agent: AgentSummary | undefined,
  fallbackId: string,
  locale: string,
): string {
  const preset = agent?.source === "built-in" ? findSpecialistRolePreset(agent.name) : undefined;
  if (preset) return locale.startsWith("zh") ? preset.labelZh : preset.labelEn;
  if (agent?.source === "plugin" && agent.name.includes(":")) {
    return agent.name.slice(agent.name.indexOf(":") + 1);
  }
  return agent?.name ?? fallbackId;
}

export function resolvePlanTeamDisplayName(
  team: RoleTeam,
  intl: ReturnType<typeof useLCodeIntl>["intl"],
): string {
  return PRESET_ROLE_TEAMS.some((preset) => preset.id === team.id && preset.name === team.name)
    ? intl.formatMessage({ id: "settings.teams." + team.id })
    : team.name;
}

export function formatWorkspaceLabel(
  workspaceKey: string,
  labels?: ReadonlyMap<string, string>,
): string {
  return labels?.get(workspaceKey) || getPathLeaf(workspaceKey) || workspaceKey;
}
