import type {
  AgentSummary,
  AgentsListResult,
  BuiltInSubagentName,
  ModelSelection,
} from "@lcode/shared";
import {
  isBuiltInSpecialistRoleName,
  isBuiltInSubagentName,
} from "@lcode/shared/specialist-role-presets";
import { parseModelPickerValue } from "@/features/conversation/model/lcodeSessionProjection.js";
import { encodeCustomModelValue } from "@/features/settings/providers/model/lcodeCustomModelValue.js";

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
