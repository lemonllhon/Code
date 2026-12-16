import { randomUUID } from "node:crypto";
import type { AgentSummary, RoleTeamMutation, SubagentsListMode } from "@lcode/shared";
import {
  resolveTeamRoles,
  teamAllowsRole,
  isBuiltInSpecialistRoleName,
  isCoreBuiltInSubagentName,
} from "@lcode/shared/specialist-role-presets";
import type { AgentsStateFile } from "./subagentStateFile.js";

export function updateRoleTeam(state: AgentsStateFile, params: RoleTeamMutation): AgentsStateFile {
  const teams = state.roleTeams;
  if (params.type === "select") {
    const key = params.workspaceIdentity?.trim() || params.workspacePath;
    if (!key?.trim()) throw new Error("Workspace path required");
    if (
      !Array.isArray(params.teamIds) ||
      params.teamIds.some((id) => !teams.some((team) => team.id === id))
    )
      throw new Error("Unknown role team");
    const projectRoleTeams = { ...state.projectRoleTeams, [key]: [...new Set(params.teamIds)] };
    if (!params.teamIds.length) delete projectRoleTeams[key];
    return { ...state, projectRoleTeams };
  }
  if (params.type === "delete")
    return { ...state, roleTeams: teams.filter((team) => team.id !== params.id) };
  if (
    params.type !== "save" ||
    !params.name.trim() ||
    !Array.isArray(params.roles) ||
    !params.roles.length
  )
    throw new Error("Invalid role team");
  const name = params.name.trim();
  if (teams.some((team) => team.id !== params.id && team.name.toLowerCase() === name.toLowerCase()))
    throw new Error("Duplicate role team name");
  if (params.id !== undefined && !teams.some((team) => team.id === params.id))
    throw new Error("Unknown role team");
  const roles = [...new Set(params.roles.map((role) => role.trim().toLowerCase()))];
  if (roles.some((role) => !role || isCoreBuiltInSubagentName(role)))
    throw new Error("Invalid specialist role");
  const next = { id: params.id ?? randomUUID(), name, roles };
  return {
    ...state,
    roleTeams:
      params.id === undefined
        ? [...teams, next]
        : teams.map((team) => (team.id === next.id ? next : team)),
  };
}
function attachEnabledState(agents: AgentSummary[], state: AgentsStateFile): AgentSummary[] {
  const disabledSet = new Set(state.disabledAgentIds);
  return agents.map((agent) => ({
    ...agent,
    enabled:
      agent.scope === "user" ||
      agent.scope === "workspace" ||
      (agent.scope === "built-in" && isBuiltInSpecialistRoleName(agent.name))
        ? !disabledSet.has(agent.id)
        : true,
  }));
}

export function applyRuntimePrecedence(agents: AgentSummary[]): AgentSummary[] {
  // 与 CLI bootstrap/src/subagents.ts 保持一致，按小写角色名去重避免混合大小写覆写造成 UI/CLI 分裂。
  const byName = new Map<string, AgentSummary>();
  for (const agent of agents) {
    byName.set(agent.name.trim().toLowerCase(), agent);
  }
  return [...byName.values()];
}

export function projectRoleTeams(
  state: AgentsStateFile,
  params: { workspacePath: string; workspaceIdentity?: string; mode: SubagentsListMode },
  discoveredAgents: AgentSummary[],
  plugins: AgentSummary[],
) {
  const key = params.workspaceIdentity?.trim() || params.workspacePath;
  const roles = state.unavailable
    ? new Set<string>()
    : params.mode === "allRuntimeScopes"
      ? resolveTeamRoles(state, params.workspacePath, params.workspaceIdentity)
      : undefined;
  // 插件短名必须随限定名一起筛选，不能凭短名加入另一个团队。
  const canonicalNames = new Map(plugins.map((agent) => [agent.path, agent.name]));
  const visible = (agent: AgentSummary) =>
    teamAllowsRole(
      roles,
      agent.source === "plugin" ? (canonicalNames.get(agent.path) ?? agent.name) : agent.name,
    );
  const agents = attachEnabledState(discoveredAgents.filter(visible), state);

  return {
    agents,
    userAgents: agents.filter((agent) => agent.source === "user"),
    pluginAgents: attachEnabledState(plugins.filter(visible), state),
    roleTeams: state.roleTeams,
    projectRoleTeams: state.projectRoleTeams,
    selectedTeamIds: Object.hasOwn(state.projectRoleTeams, key) ? state.projectRoleTeams[key] : [],
  };
}
