import type { LCodeProvider } from "../session/lcode-task-types-core.js";
import { modelSelectionSchema, type ModelSelection } from "../providers/model-selection.js";

export type AgentScope = "built-in" | "workspace" | "user";

export type AgentSource = "built-in" | "user" | "plugin";

export type CoreBuiltInSubagentName = "general-purpose" | "Explore";

export type BuiltInSpecialistRoleName =
  | "product_manager"
  | "architect"
  | "ui_designer"
  | "frontend"
  | "backend"
  | "database"
  | "reviewer"
  | "tester"
  | "researcher"
  | "devops";

export type BuiltInSubagentName = CoreBuiltInSubagentName | BuiltInSpecialistRoleName;

export type BuiltInSubagentModelSelectionOverrides = Partial<
  Record<BuiltInSubagentName, ModelSelection>
>;

export const WORKFLOW_ACTOR_ROLES = [
  "investigate",
  "plan",
  "implement",
  "review",
  "summarize",
] as const;

export type WorkflowActorRole = (typeof WORKFLOW_ACTOR_ROLES)[number];

export type WorkflowRoleModelSelectionOverrides = Partial<
  Record<WorkflowActorRole, ModelSelection>
>;

export function parseWorkflowRoleModelSelectionOverrides(
  value: unknown,
): WorkflowRoleModelSelectionOverrides {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const result: WorkflowRoleModelSelectionOverrides = {};
  for (const role of WORKFLOW_ACTOR_ROLES) {
    const parsed = modelSelectionSchema.safeParse(record[role]);
    if (parsed.success) result[role] = parsed.data;
  }
  return result;
}

export type PluginSubagentModelSelectionOverrides = Readonly<Record<string, ModelSelection>>;

/** 正式 reader 只接受结构化覆盖，不在读取时解释旧双 map 或重新匹配 Provider。 */
export function parsePluginSubagentModelSelectionOverrides(
  value: unknown,
): PluginSubagentModelSelectionOverrides {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([id, candidate]) => {
      const selection = modelSelectionSchema.safeParse(candidate);
      return id.startsWith("plugin:") && selection.success ? [[id, selection.data]] : [];
    }),
  );
}

export type AgentPermissionMode = "auto" | "plan";

export type AgentColor =
  | "red"
  | "blue"
  | "green"
  | "yellow"
  | "purple"
  | "orange"
  | "pink"
  | "cyan";

export type SubagentsListMode = "allRuntimeScopes" | "settingsUserOnly" | "teamManagement";

export interface RoleTeam {
  exclusive?: boolean;
  id: string;
  name: string;
  roles: string[];
}
export interface RoleTeamState {
  roleTeams: RoleTeam[];
  projectExclusiveRoles?: Record<string, string[]>;
  projectExtraRoles?: Record<string, string[]>;
  projectRoleTeams: Record<string, string[]>;
}
export type RoleTeamMutation =
  | {
      type: "exclusive" | "individual";
      expectedRoles?: string[];
      workspacePath: string;
      workspaceIdentity?: string;
      roles: string[];
    }
  | { type: "save"; id?: string; name: string; roles: string[]; exclusive?: boolean }
  | { type: "delete"; id: string }
  | {
      type: "select";
      workspacePath: string;
      workspaceIdentity?: string;
      teamIds: string[];
      extraRoles?: string[];
    };

export interface AgentSummary {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  color?: AgentColor;
  modelSelection?: ModelSelection;
  defaultModelSelection?: ModelSelection;
  modelSelectionOverride?: ModelSelection;
  tools?: string[];
  disallowedTools?: string[];
  isolated?: boolean;
  injectAgentsMd?: boolean;
  skills?: string[];
  permissionMode?: AgentPermissionMode;
  maxTurns?: number;
  background?: boolean;
  mcpServers?: unknown[];
  path: string;
  scope: AgentScope;
  source: AgentSource;
  enabled: boolean;
  readOnly?: boolean;
  projectPath?: string;
  pluginId?: string;
  pluginName?: string;
  diagnostics?: AgentDiagnostic[];
}

export interface AgentDiagnostic {
  code: string;
  message: string;
  path?: string;
}

export interface AgentsCapability {
  userScopeAvailable: boolean;
  userScopeReason?: "desktop_only";
}

export interface AgentsListResult {
  modelPlans?: import("./model-plans.js").ModelPlanState;
  roleTeams?: RoleTeam[];
  projectExclusiveRoles?: Record<string, string[]>;
  projectExtraRoles?: Record<string, string[]>;
  projectRoleTeams?: Record<string, string[]>;
  selectedTeamIds?: string[];
  agents: AgentSummary[];
  userAgents: AgentSummary[];
  pluginAgents: AgentSummary[];
  workflowRoleModelOverrides?: WorkflowRoleModelSelectionOverrides;
  /** 多专业角色自动分工开关；缺席时按 true 兼容旧版远端服务端。 */
  autoRoleDelegation?: boolean;
  capability: AgentsCapability;
  diagnostics?: AgentDiagnostic[];
}

export interface AutoRoleDelegationParams {
  enabled: boolean;
}

/** 批量导入 LCode 角色（支持从 LCode 导出的角色包或单个角色文件写入目标作用域）。 */
export interface ImportRolesParams {
  roles: SubAgentConfig[];
  scope?: "user" | "workspace";
  workspacePath?: string;
  overwrite?: boolean;
}

export interface ImportRolesResult {
  imported: string[];
  skipped: string[];
  failed: Array<{ name: string; error: string }>;
}

/** Agent 配置，用于创建/更新 agent */
export interface SubAgentConfig {
  name: string;
  description: string;
  systemPrompt: string;
  color?: AgentColor;
  modelSelection?: ModelSelection;
  tools?: string[];
  disallowedTools?: string[];
  isolated?: boolean;
  injectAgentsMd?: boolean;
  skills?: string[];
  permissionMode?: AgentPermissionMode;
  maxTurns?: number;
  background?: boolean;
  mcpServers?: unknown[];
}

/** Agent 创建参数 */
export interface AgentCreateParams {
  config: SubAgentConfig;
  provider: LCodeProvider;
  scope?: "user" | "workspace";
  workspacePath?: string;
  workspaceIdentity?: string;
}

/** Agent 更新参数 */
export interface AgentUpdateParams {
  agentId: string;
  config: SubAgentConfig;
  oldFilePath?: string;
  provider: LCodeProvider;
  scope?: "user" | "workspace";
  workspacePath?: string;
  workspaceIdentity?: string;
}

/** Agent 删除参数 */
export interface AgentDeleteParams {
  agentId: string;
  filePath: string;
  scope?: "user" | "workspace";
  workspacePath?: string;
  workspaceIdentity?: string;
}

export interface BuiltInSubagentModelOverrideParams {
  agentName: BuiltInSubagentName;
  modelSelection?: ModelSelection;
}

export interface PluginSubagentModelOverrideParams {
  agentId: string;
  modelSelection?: ModelSelection;
}

export interface WorkflowRoleModelOverrideParams {
  role: WorkflowActorRole;
  modelSelection?: ModelSelection;
}

/**
 * 插件 subagent 的稳定 id：`plugin:<pluginId>:<裸名小写>`。
 * pluginId 为 `<name>@<marketplace>`，不含版本，插件升级后 id 不变，覆盖随之保留。
 * services 与 CLI bootstrap 都用它做 agents-state.json 的键，必须共用一处实现。
 */
export function createPluginAgentStateId(pluginId: string, agentName: string): string {
  return `plugin:${pluginId}:${agentName.trim().toLowerCase()}`;
}

export function createAgentStateId(input: {
  name: string;
  scope: AgentScope;
  source: AgentSource;
}): string {
  return `${input.source}:${input.scope}:${input.name.trim().toLowerCase()}`;
}
