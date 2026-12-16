import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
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
import { migrateSubagentStateFile, withFileLock } from "@lcode/shared/node";
import { atomicWriteText } from "#src/foundation/fs/atomicFileUtils.js";
import { resolveSubagentStateFile, type SubagentStorageOptions } from "./subagentStorage.js";

export interface AgentsStateFile extends RoleTeamState {
  modelPlans: ModelPlanState;
  builtInModelSelectionOverrides: BuiltInSubagentModelSelectionOverrides;
  pluginAgentModelSelectionOverrides: PluginSubagentModelSelectionOverrides;
  workflowRoleModelSelectionOverrides: WorkflowRoleModelSelectionOverrides;
  /** 多专业角色自动分工开关；旧文件缺省时按 true 处理。 */
  autoRoleDelegation: boolean;
  disabledAgentIds: string[];
  unavailable?: boolean;
  // 仅供旧版本回滚保留；新版存在选择字段后，禁止再从这两个字段恢复覆盖。
  builtInModelOverrides?: unknown;
  builtInThoughtLevelOverrides?: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeBuiltInSelectionOverrides(
  structured: unknown,
): BuiltInSubagentModelSelectionOverrides {
  const result: BuiltInSubagentModelSelectionOverrides = {};
  const structuredRecord = isRecord(structured) ? structured : {};
  for (const name of ALL_BUILT_IN_SUBAGENT_NAMES) {
    const selection = modelSelectionSchema.safeParse(structuredRecord[name]).data;
    if (selection) result[name] = selection;
  }
  return result;
}

function emptyAgentsState(): AgentsStateFile {
  return {
    ...normalizeRoleTeamState({}),
    modelPlans: normalizeModelPlanState(undefined),
    builtInModelSelectionOverrides: {},
    pluginAgentModelSelectionOverrides: {},
    workflowRoleModelSelectionOverrides: {},
    autoRoleDelegation: true,
    disabledAgentIds: [],
  };
}

function parseAgentsStateJson(raw: string): AgentsStateFile {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    throw new SyntaxError("Invalid agents-state.json root value");
  }
  const plugins = parsePluginSubagentModelSelectionOverrides(
    parsed.pluginAgentModelSelectionOverrides,
  );
  const selections = normalizeBuiltInSelectionOverrides(parsed.builtInModelSelectionOverrides);
  return {
    ...parsed,
    ...normalizeRoleTeamState(parsed),
    modelPlans: normalizeModelPlanState(parsed.modelPlans, selections, plugins),
    builtInModelSelectionOverrides: selections,
    pluginAgentModelSelectionOverrides: plugins,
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
}

async function readAgentsStateAtPath(
  stateFile: string,
  options: { failClosed: boolean },
): Promise<AgentsStateFile> {
  try {
    const raw = await readFile(stateFile, "utf-8");
    return parseAgentsStateJson(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return emptyAgentsState();
    }
    // 根因：过去读失败（JSON 损坏或 Windows 瞬时文件锁）一律静默返回空状态，
    // 紧接着的写操作会把用户全部模型覆写与禁用清单永久清空。
    // 修复依据：写入路径 failClosed=true 直接抛错保护原文件；只读列表查询降级为空状态不阻塞展示。
    if (options.failClosed) {
      throw error;
    }
    return { ...emptyAgentsState(), unavailable: true };
  }
}

export async function readAgentStateFile(
  options?: SubagentStorageOptions,
): Promise<AgentsStateFile> {
  const stateFile = await resolveSubagentStateFile(options);
  await migrateSubagentStateFile(stateFile);
  return readAgentsStateAtPath(stateFile, { failClosed: false });
}

/**
 * 跨进程文件锁保护的原子读-改-写，避免多窗口并发修改 `v2/agents-state.json` 互相覆盖丢失更新，
 * 并在读取损坏/锁冲突时 fail-closed 拒绝静默抹掉既有配置。
 */
export async function mutateAgentStateFile(
  updater: (state: AgentsStateFile) => AgentsStateFile | Promise<AgentsStateFile>,
  options?: SubagentStorageOptions,
): Promise<void> {
  const stateFile = await resolveSubagentStateFile(options);
  await migrateSubagentStateFile(stateFile);
  await mkdir(dirname(stateFile), { recursive: true });
  await withFileLock(stateFile, async () => {
    const current = await readAgentsStateAtPath(stateFile, { failClosed: true });
    const next = await updater(current);
    await atomicWriteText(stateFile, JSON.stringify(next, null, 2), { useFileLock: false });
  });
}
