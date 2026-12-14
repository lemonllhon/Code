import type { AgentProfile } from "@lcode/core";
import { createAgentStateId, type BuiltInSubagentModelSelectionOverrides } from "@lcode/shared";
import {
  SPECIALIST_ROLE_PRESETS,
  SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS,
} from "@lcode/shared/specialist-role-presets";

/**
 * 构造 10 个内置增强版研发专业角色运行时 Profile（默认继承会话模型与推理强度）。
 * 跳过在 `v2/agents-state.json` 中显式禁用的内置专业角色，并按需附加可选模型覆写。
 */
export function createBuiltInSpecialistProfiles(input: {
  disabledAgentIds: ReadonlySet<string>;
  builtInModelSelectionOverrides: BuiltInSubagentModelSelectionOverrides;
}): Map<string, AgentProfile> {
  const profilesByName = new Map<string, AgentProfile>();
  for (const preset of SPECIALIST_ROLE_PRESETS) {
    const builtInId = createAgentStateId({
      name: preset.name,
      scope: "built-in",
      source: "built-in",
    });
    if (input.disabledAgentIds.has(builtInId)) continue;
    const modelOverride = input.builtInModelSelectionOverrides[preset.name];
    profilesByName.set(preset.name.toLowerCase(), {
      name: preset.name,
      description: preset.description,
      color: preset.color,
      injectAgentsMd: true,
      maxTurns: preset.maxTurns,
      ...(modelOverride ? { modelSelection: modelOverride } : {}),
      ...(preset.readOnly
        ? {
            disallowedTools: [...SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS],
            permissionMode: preset.permissionMode ?? "plan",
          }
        : preset.permissionMode
          ? { permissionMode: preset.permissionMode }
          : {}),
      path: `built-in:${preset.name}`,
      source: "built-in",
      systemPrompt: preset.systemPrompt,
    });
  }
  return profilesByName;
}
