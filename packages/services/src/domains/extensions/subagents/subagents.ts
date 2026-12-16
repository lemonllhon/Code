import type {
  LCodeProvider,
  RoleTeamMutation,
  ModelPlanMutation,
  AgentSummary,
  AgentsListResult,
  AgentCreateParams,
  AgentUpdateParams,
  AgentDeleteParams,
  AutoRoleDelegationParams,
  BuiltInSubagentModelOverrideParams,
  ImportRolesParams,
  ImportRolesResult,
  PluginSubagentModelOverrideParams,
  WorkflowRoleModelOverrideParams,
  SubagentsListMode,
} from "@lcode/shared";
import { ServiceChannels } from "@lcode/shared";
import { createServiceDescriptor } from "#src/di/descriptors.js";

export interface ISubagentsService {
  list(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    provider?: LCodeProvider;
    mode?: SubagentsListMode;
  }): Promise<AgentsListResult>;

  mutateModelPlan(params: ModelPlanMutation): Promise<void>;
  mutateRoleTeam(params: RoleTeamMutation): Promise<void>;

  setEnabled(params: { agentId: string; enabled: boolean }): Promise<void>;

  setBuiltInModelOverride(params: BuiltInSubagentModelOverrideParams): Promise<void>;

  /** 只写用户 state 的完整覆盖，不改插件 Markdown。 */
  setPluginAgentModelOverride(params: PluginSubagentModelOverrideParams): Promise<void>;

  /** 设置工作流职责角色（investigate/plan/implement/review/summarize）的全局默认模型覆盖。 */
  setWorkflowRoleModelOverride(params: WorkflowRoleModelOverrideParams): Promise<void>;

  /** 设置主会话多专业角色自动分工开关。 */
  setAutoRoleDelegation(params: AutoRoleDelegationParams): Promise<void>;

  /** 批量导入 LCode 角色至用户目录或当前工作区目录（默认跳过同名文件）。 */
  importRoles(params: ImportRolesParams): Promise<ImportRolesResult>;

  /** 创建新的 agent 文件 */
  createAgent(params: AgentCreateParams): Promise<{ agent: AgentSummary }>;

  /** 更新现有 agent 文件 */
  updateAgent(params: AgentUpdateParams): Promise<{ agent: AgentSummary }>;

  /** 删除 agent 文件 */
  deleteAgent(params: AgentDeleteParams): Promise<void>;
}

export const ISubagentsService = createServiceDescriptor<ISubagentsService>(
  ServiceChannels.Subagents,
);
