import type {
  AgentColor,
  AgentSummary,
  AgentsListResult,
  BuiltInSubagentName,
  ModelSelection,
} from "@lcode/shared";
import {
  isBuiltInSpecialistRoleName,
  isBuiltInSubagentName,
} from "@lcode/shared/specialist-role-presets";
import type { ModelSelectionView } from "@lcode/services";
import type { ModelSelectGroup } from "@/features/composer/ModelConfigSelect.js";
import { parseModelPickerValue } from "@/features/conversation/model/lcodeSessionProjection.js";
import { encodeCustomModelValue } from "@/features/settings/providers/model/lcodeCustomModelValue.js";
import { resolveModelDisplayName } from "@/features/settings/providers/model/modelSelectionGroups.js";
import { resolveModelThoughtOption } from "@/features/settings/providers/model/modelThoughtOption.js";
import type { SubagentReasoningFieldState } from "./SubagentReasoningField.js";

export const INHERIT_MODEL_VALUE = "inherit";
export const MODEL_ITEM_NEVER_LOCKED = () => false;

// 补齐内置已支持的 LSP 与 NotebookEdit，保证自定义 Profile 在普通子代理与工作流中可完整配置工具面。
export const TOOL_OPTIONS = [
  "Read",
  "Outline",
  "Grep",
  "Glob",
  "LSP",
  "Bash",
  "BashBatch",
  "Edit",
  "Write",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "TodoWrite",
] as const;

export const TOOL_OPTION_SET = new Set<string>(TOOL_OPTIONS);
export const RISKY_TOOLS = new Set<string>(["Bash", "BashBatch", "Edit", "Write", "NotebookEdit"]);

export function projectSettingsSubagents(result: AgentsListResult): AgentSummary[] {
  return [...result.agents.filter((agent) => agent.source !== "plugin"), ...result.pluginAgents];
}

export function isEditableUserAgent(agent: AgentSummary): boolean {
  return (
    (agent.scope === "user" || agent.scope === "workspace") &&
    agent.source === "user" &&
    agent.readOnly !== true
  );
}

export function supportsEnabledToggle(agent: AgentSummary): boolean {
  return (
    (isEditableUserAgent(agent) && agent.scope === "user") ||
    (isBuiltInAgent(agent) && isBuiltInSpecialistRoleName(agent.name))
  );
}

export function isBuiltInAgent(agent: AgentSummary): boolean {
  return agent.scope === "built-in" || agent.source === "built-in";
}

export function getBuiltInSubagentName(agent: AgentSummary): BuiltInSubagentName | null {
  if (!isBuiltInAgent(agent)) return null;
  const trimmed = agent.name.trim();
  return isBuiltInSubagentName(trimmed) ? trimmed : null;
}

export function supportsModelOverride(agent: AgentSummary): boolean {
  return getBuiltInSubagentName(agent) !== null || agent.source === "plugin";
}

export function getKnownTools(values: readonly string[] | undefined): string[] {
  return values?.filter((tool) => TOOL_OPTION_SET.has(tool)) ?? [];
}

export function getPreservedTools(values: readonly string[] | undefined): string[] {
  return values?.filter((tool) => !TOOL_OPTION_SET.has(tool)) ?? [];
}

export function mergeTools(
  selectedTools: readonly string[],
  preservedTools: readonly string[],
): string[] | undefined {
  const result = [...selectedTools, ...preservedTools].filter(
    (tool, index, tools) => tool.length > 0 && tools.indexOf(tool) === index,
  );
  return result.length > 0 ? result : undefined;
}

export function allowsAllTools(tools: readonly string[] | undefined): boolean {
  return !tools || tools.length === 0 || tools.some((tool) => tool.trim() === "*");
}

export function toPersistedModel(model: string): string | undefined {
  const trimmedModel = model.trim();
  return trimmedModel && trimmedModel !== INHERIT_MODEL_VALUE ? trimmedModel : undefined;
}

export function toSubagentModelValue(selection: ModelSelection | undefined): string {
  return selection
    ? encodeCustomModelValue(selection.providerId, selection.modelId)
    : INHERIT_MODEL_VALUE;
}

export function toSubagentModelSelection(
  model: string | undefined,
  thoughtLevel?: string,
  previous?: ModelSelection,
): ModelSelection | undefined {
  const persistedModel = model ? toPersistedModel(model) : undefined;
  if (!persistedModel) return undefined;
  const selection = parseModelPickerValue(persistedModel);
  const reasoningLevel = thoughtLevel?.trim();
  const speed =
    previous?.providerId === selection.providerId && previous.modelId === selection.modelId
      ? previous.options?.speed
      : undefined;
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    ...(reasoningLevel || speed
      ? { options: { ...(reasoningLevel ? { reasoningLevel } : {}), ...(speed ? { speed } : {}) } }
      : {}),
  };
}

export interface AgentGroups {
  builtIn: AgentSummary[];
  plugin: AgentSummary[];
  user: AgentSummary[];
}

export interface SubagentFormInitialState {
  name: string;
  description: string;
  color: AgentColor;
  model: string;
  thoughtLevel?: string;
  injectAgentsMd: boolean;
  inheritAllTools: boolean;
  selectedTools: string[];
  preservedTools: string[];
  systemPrompt: string;
}

export function resolveSubagentThoughtOptionState(params: {
  model: string;
  modelAvailable: boolean;
  modelSelectionView?: ModelSelectionView | null;
  modelSelectionLoading: boolean;
  thoughtLevel?: string;
}): SubagentReasoningFieldState {
  const persistedModel = toPersistedModel(params.model);
  if (!persistedModel || !params.modelAvailable) {
    return { kind: "not-applicable" };
  }
  const modelSelection = parseModelPickerValue(persistedModel);
  const explicitThoughtLevel = params.thoughtLevel?.trim();

  // Settings 只管理 Local Environment，模型能力与候选统一来自 Local Host View。
  const metadataOption = params.modelSelectionView
    ? resolveModelThoughtOption({
        modelSelectionView: params.modelSelectionView,
        providerId: modelSelection.providerId,
        modelId: modelSelection.modelId,
        currentValue: explicitThoughtLevel,
      })
    : null;
  if (metadataOption) {
    return { kind: "supported", option: metadataOption };
  }
  if (params.modelSelectionLoading) {
    return { kind: "unknown", status: "loading" };
  }
  return { kind: "unsupported" };
}

export function isSubagentThoughtLevelAvailable(
  state: SubagentReasoningFieldState,
  thoughtLevel: string | undefined,
): boolean {
  const normalizedThoughtLevel = thoughtLevel?.trim();
  if (!normalizedThoughtLevel) return true;
  if (state.kind === "unknown" || state.kind === "not-applicable") return true;
  if (state.kind === "unsupported") return false;
  return Boolean(
    state.option.type === "select" &&
    state.option.options?.some((entry) => entry.value === normalizedThoughtLevel),
  );
}

export function resolvedSubagentThoughtLevel(
  state: SubagentReasoningFieldState,
): string | undefined {
  return state.kind === "supported" && typeof state.option.currentValue === "string"
    ? state.option.currentValue
    : undefined;
}

export function isSubagentModelAvailable(
  modelGroups: readonly ModelSelectGroup[],
  model: string | undefined,
  modelSelectionLoading = false,
): boolean {
  const trimmedModel = model?.trim();
  if (!trimmedModel || trimmedModel === INHERIT_MODEL_VALUE) return true;
  if (modelSelectionLoading) return true;
  return modelGroups.some((group) => group.items.some((item) => item.value === trimmedModel));
}

export function createSubagentFormInitialState(
  initial?: Pick<
    AgentSummary,
    | "name"
    | "description"
    | "color"
    | "modelSelection"
    | "tools"
    | "systemPrompt"
    | "injectAgentsMd"
  >,
): SubagentFormInitialState {
  return {
    name: initial?.name ?? "",
    description: initial?.description ?? "",
    color: initial?.color ?? "yellow",
    model: toSubagentModelValue(initial?.modelSelection),
    thoughtLevel: initial?.modelSelection?.options?.reasoningLevel,
    injectAgentsMd: initial?.injectAgentsMd ?? true,
    inheritAllTools: initial?.tools === undefined || initial.tools.length === 0,
    selectedTools: getKnownTools(initial?.tools),
    preservedTools: getPreservedTools(initial?.tools),
    systemPrompt: initial?.systemPrompt ?? "",
  };
}

export function createSubagentFormInitialStateKey(initial?: AgentSummary): string {
  return JSON.stringify({
    id: initial?.id ?? null,
    ...createSubagentFormInitialState(initial),
  });
}

export function resolveSubagentModelLabel(params: {
  inheritLabel: string;
  modelGroups: readonly ModelSelectGroup[];
  model: string | undefined;
}): string {
  const trimmedModel = params.model?.trim();
  if (!trimmedModel || trimmedModel === INHERIT_MODEL_VALUE) {
    return params.inheritLabel;
  }
  return resolveModelDisplayName(params.modelGroups, trimmedModel) ?? trimmedModel;
}

export function groupAgentsByScope(agents: readonly AgentSummary[]): AgentGroups {
  const groups: AgentGroups = { builtIn: [], plugin: [], user: [] };
  for (const agent of agents) {
    if (isEditableUserAgent(agent)) {
      groups.user.push(agent);
    } else if (agent.source === "plugin") {
      groups.plugin.push(agent);
    } else {
      groups.builtIn.push(agent);
    }
  }
  return groups;
}

/** 按完整插件 ID 分组，避免同名 marketplace 的子智能体互相合并。 */
export function groupPluginAgentsById(
  agents: readonly AgentSummary[],
): Array<[string, AgentSummary[]]> {
  const groups = new Map<string, AgentSummary[]>();
  for (const agent of agents) {
    const key =
      agent.pluginId?.trim() || agent.pluginName?.trim() || agent.name.split(":", 1)[0] || "Plugin";
    groups.set(key, [...(groups.get(key) ?? []), agent]);
  }
  return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
}
