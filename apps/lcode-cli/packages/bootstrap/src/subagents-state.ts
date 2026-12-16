import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  modelSelectionSchema,
  type RoleTeamState,
  normalizeModelPlanState,
  type ModelPlanState,
  parsePluginSubagentModelSelectionOverrides,
  parseWorkflowRoleModelSelectionOverrides,
  type BuiltInSubagentModelSelectionOverrides,
  type PluginSubagentModelSelectionOverrides,
  type WorkflowRoleModelSelectionOverrides,
} from "@lcode/shared";
import {
  ALL_BUILT_IN_SUBAGENT_NAMES,
  normalizeRoleTeamState,
} from "@lcode/shared/specialist-role-presets";

export interface AgentStateSnapshot extends RoleTeamState {
  modelPlans: ModelPlanState;
  unavailable?: boolean;
  builtInModelSelectionOverrides: BuiltInSubagentModelSelectionOverrides;
  pluginAgentModelSelectionOverrides: PluginSubagentModelSelectionOverrides;
  workflowRoleModelSelectionOverrides: WorkflowRoleModelSelectionOverrides;
  autoRoleDelegation: boolean;
  disabledAgentIds: Set<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeBuiltInSelectionOverrides(
  structured: unknown,
): BuiltInSubagentModelSelectionOverrides {
  const result: BuiltInSubagentModelSelectionOverrides = {};
  const structuredRecord = isRecord(structured) ? structured : {};
  for (const name of ALL_BUILT_IN_SUBAGENT_NAMES) {
    const parsed = modelSelectionSchema.safeParse(structuredRecord[name]);
    if (parsed.success) result[name] = parsed.data;
  }
  return result;
}

function readAgentStateStrict(storageRoot: string): AgentStateSnapshot {
  const parsed: unknown = JSON.parse(
    readFileSync(join(storageRoot, "v2", "agents-state.json"), "utf8"),
  );
  if (!isRecord(parsed)) throw new Error("Invalid agents-state.json root value");
  const plugins = parsePluginSubagentModelSelectionOverrides(
    parsed.pluginAgentModelSelectionOverrides,
  );
  const selections = normalizeBuiltInSelectionOverrides(parsed.builtInModelSelectionOverrides);
  return {
    ...normalizeRoleTeamState(parsed),
    modelPlans: normalizeModelPlanState(parsed.modelPlans, selections, plugins),
    pluginAgentModelSelectionOverrides: plugins,
    builtInModelSelectionOverrides: selections,
    workflowRoleModelSelectionOverrides: parseWorkflowRoleModelSelectionOverrides(
      parsed.workflowRoleModelSelectionOverrides,
    ),
    autoRoleDelegation:
      typeof parsed.autoRoleDelegation === "boolean" ? parsed.autoRoleDelegation : true,
    disabledAgentIds: new Set(
      Array.isArray(parsed.disabledAgentIds)
        ? parsed.disabledAgentIds.filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0,
          )
        : [],
    ),
  };
}

export function readAgentState(storageRoot: string): AgentStateSnapshot {
  try {
    return readAgentStateStrict(storageRoot);
  } catch (error) {
    return {
      // 损坏或临时无法读取时不能把已限制的项目重新放开。
      unavailable: (error as NodeJS.ErrnoException).code !== "ENOENT",
      ...normalizeRoleTeamState({}),
      modelPlans: normalizeModelPlanState(undefined),
      builtInModelSelectionOverrides: {},
      pluginAgentModelSelectionOverrides: {},
      workflowRoleModelSelectionOverrides: {},
      autoRoleDelegation: true,
      disabledAgentIds: new Set(),
    };
  }
}

/** 读取最新磁盘 `v2/agents-state.json` 模型覆盖快照（不存在或损坏时返回 undefined，以回退启动快照）。 */
export function readLatestSubagentModelOverrides(
  storageRoot: string | undefined,
):
  | Pick<
      AgentStateSnapshot,
      "builtInModelSelectionOverrides" | "workflowRoleModelSelectionOverrides"
    >
  | undefined {
  if (!storageRoot || !existsSync(join(storageRoot, "v2", "agents-state.json"))) return undefined;
  try {
    const state = readAgentStateStrict(storageRoot);
    return {
      builtInModelSelectionOverrides: state.builtInModelSelectionOverrides,
      workflowRoleModelSelectionOverrides: state.workflowRoleModelSelectionOverrides,
    };
  } catch {
    return undefined;
  }
}
