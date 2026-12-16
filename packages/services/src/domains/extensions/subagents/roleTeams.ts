import { findPlanRule } from "@lcode/shared";
import { updateModelPlanState } from "./modelPlans.js";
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
    const projectExtraRoles = { ...state.projectExtraRoles };
    const extras = params.extraRoles ?? projectExtraRoles[key] ?? [];
    if (
      !Array.isArray(extras) ||
      extras.some(
        (name) => typeof name !== "string" || !name.trim() || isCoreBuiltInSubagentName(name),
      )
    )
      throw new Error("Invalid extra roles");
    if (!params.teamIds.length || !extras.length) delete projectExtraRoles[key];
    else projectExtraRoles[key] = [...new Set(extras.map((name) => name.trim().toLowerCase()))];
    return { ...state, projectRoleTeams, projectExtraRoles };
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
    projectExtraRoles: state.projectExtraRoles,
    projectRoleTeams: state.projectRoleTeams,
    selectedTeamIds: Object.hasOwn(state.projectRoleTeams, key) ? state.projectRoleTeams[key] : [],
  };
}

// 用户角色被多个团队按名称引用。工作区角色仅调整本项目，避免改动其他工作区的同名成员。
export function renameRoleReferences(
  state: AgentsStateFile,
  previousId: string,
  next: AgentSummary,
  workspace?: string,
) {
  const prefix = "user:" + next.scope + ":";
  if (!previousId.startsWith(prefix)) throw new Error("Invalid role identity");
  const before = previousId.slice(prefix.length);
  const after = next.name.toLowerCase();
  const replaceName = (names: string[]) => [
    ...new Set(names.map((name) => (name.toLowerCase() === before ? after : name))),
  ];
  const disabled = new Set(state.disabledAgentIds);
  if (disabled.delete(previousId)) disabled.add(next.id);
  state.disabledAgentIds = [...disabled].sort();
  if (workspace) {
    const roles = resolveTeamRoles(state, workspace);
    if (roles?.has(before)) {
      const extras = (state.projectExtraRoles ??= {});
      extras[workspace] = replaceName([...(extras[workspace] ?? []), before]);
    }
  } else {
    for (const team of state.roleTeams) team.roles = replaceName(team.roles);
    for (const [key, names] of Object.entries(state.projectExtraRoles ?? {}))
      state.projectExtraRoles![key] = replaceName(names);
  }
  const plans = state.modelPlans;
  if (plans.inherit[previousId] && !workspace) {
    if (plans.inherit[next.id]) throw new Error("Role inheritance conflict");
    plans.inherit[next.id] = plans.inherit[previousId];
    delete plans.inherit[previousId];
  }
  for (const plan of plans.plans) {
    if (workspace && plans.projects[workspace] !== plan.id) continue;
    const rule = findPlanRule(plan, previousId);
    const migrated = plan.migratedProfileIds?.includes(previousId);
    if (!rule && !migrated) continue;
    if (plan.roleRules?.[next.id]) throw new Error("Role model rule conflict");
    const edited = structuredClone(plan);
    if (rule) {
      edited.roleRules ??= {};
      edited.roleRules[next.id] = rule;
      delete edited.roleRules[previousId];
    }
    if (migrated)
      edited.migratedProfileIds = edited.migratedProfileIds?.map((id) =>
        id === previousId ? next.id : id,
      );
    if (workspace && Object.values(plans.projects).filter((id) => id === plan.id).length > 1) {
      // 共享方案中的项目同名规则仍属于其他工作区，因此为本项目分离副本。
      const name = plan.name.slice(0, 66) + " · " + randomUUID().slice(0, 8);
      state.modelPlans = updateModelPlanState(plans, {
        type: "save",
        plan: { ...edited, id: undefined, name },
        bind: { workspacePath: workspace, expectedId: plan.id },
      });
      break;
    }
    Object.assign(plan, edited, { revision: (plan.revision ?? 0) + 1 });
  }
  return state;
}
