import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  modelSelectionSchema,
  parsePluginSubagentModelSelectionOverrides,
  parseWorkflowRoleModelSelectionOverrides,
  type BuiltInSubagentModelSelectionOverrides,
  type PluginSubagentModelSelectionOverrides,
  type WorkflowRoleModelSelectionOverrides,
} from "@lcode/shared";
import { migrateSubagentStateFile } from "@lcode/shared/node";
import { atomicWriteText } from "#src/foundation/fs/atomicFileUtils.js";
import { resolveSubagentStateFile, type SubagentStorageOptions } from "./subagentStorage.js";

export interface AgentsStateFile {
  builtInModelSelectionOverrides: BuiltInSubagentModelSelectionOverrides;
  pluginAgentModelSelectionOverrides: PluginSubagentModelSelectionOverrides;
  workflowRoleModelSelectionOverrides: WorkflowRoleModelSelectionOverrides;
  /** 多专业角色自动分工开关；旧文件缺省时按 true 处理。 */
  autoRoleDelegation: boolean;
  disabledAgentIds: string[];
  // 仅供旧版本回滚保留；新版存在选择字段后，禁止再从这两个字段恢复覆盖。
  builtInModelOverrides?: unknown;
  builtInThoughtLevelOverrides?: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeBuiltInSelectionOverrides(
  structured: unknown,
): BuiltInSubagentModelSelectionOverrides {
  const result: BuiltInSubagentModelSelectionOverrides = {};
  const structuredRecord = isRecord(structured) ? (structured as Record<string, unknown>) : {};
  const generalPurpose = modelSelectionSchema.safeParse(structuredRecord["general-purpose"]).data;
  const explore = modelSelectionSchema.safeParse(structuredRecord.Explore).data;
  if (generalPurpose) result["general-purpose"] = generalPurpose;
  if (explore) result.Explore = explore;
  return result;
}

export function emptyAgentsState(): AgentsStateFile {
  return {
    builtInModelSelectionOverrides: {},
    pluginAgentModelSelectionOverrides: {},
    workflowRoleModelSelectionOverrides: {},
    autoRoleDelegation: true,
    disabledAgentIds: [],
  };
}

export async function readAgentStateFile(
  options?: SubagentStorageOptions,
): Promise<AgentsStateFile> {
  await migrateSubagentStateFile(await resolveSubagentStateFile(options));
  try {
    const raw = await readFile(await resolveSubagentStateFile(options), "utf-8");
    const parsed = JSON.parse(raw) as {
      builtInModelSelectionOverrides?: unknown;
      pluginAgentModelSelectionOverrides?: unknown;
      workflowRoleModelSelectionOverrides?: unknown;
      autoRoleDelegation?: unknown;
      builtInModelOverrides?: unknown;
      builtInThoughtLevelOverrides?: unknown;
      disabledAgentIds?: unknown;
    };
    const selections = normalizeBuiltInSelectionOverrides(parsed.builtInModelSelectionOverrides);
    return {
      ...parsed,
      builtInModelSelectionOverrides: selections,
      pluginAgentModelSelectionOverrides: parsePluginSubagentModelSelectionOverrides(
        parsed.pluginAgentModelSelectionOverrides,
      ),
      workflowRoleModelSelectionOverrides: parseWorkflowRoleModelSelectionOverrides(
        parsed.workflowRoleModelSelectionOverrides,
      ),
      autoRoleDelegation:
        typeof parsed.autoRoleDelegation === "boolean" ? parsed.autoRoleDelegation : true,
      disabledAgentIds: Array.isArray(parsed.disabledAgentIds)
        ? parsed.disabledAgentIds.filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0,
          )
        : [],
    };
  } catch {
    return emptyAgentsState();
  }
}

export async function writeAgentStateFile(
  next: AgentsStateFile,
  options?: SubagentStorageOptions,
): Promise<void> {
  const stateFile = await resolveSubagentStateFile(options);
  await mkdir(dirname(stateFile), { recursive: true });
  await atomicWriteText(stateFile, JSON.stringify(next, null, 2));
}
