import { findPlanRule } from "@lcode/shared";
import { updateModelPlanState } from "./modelPlans.js";
import { randomUUID } from "node:crypto";
import type { AgentSummary, RoleTeamMutation, SubagentsListMode } from "@lcode/shared";
import {
  exclusiveRoleNames,
  resolveTeamRoles,
  teamAllowsRole,
  isBuiltInSpecialistRoleName,
  isCoreBuiltInSubagentName,
} from "@lcode/shared/specialist-role-presets";
import type { AgentsStateFile } from "./subagentStateFile.js";

function replaceTeams(
  state: AgentsStateFile,
  roleTeams: AgentsStateFile["roleTeams"],
): AgentsStateFile {
  const restricted = exclusiveRoleNames(roleTeams);
  const projectExclusiveRoles: Record<string, string[]> = {};
  for (const [key, roles] of Object.entries(state.projectExclusiveRoles ?? {})) {
    const retained = roles.filter((name) => restricted.has(name));
    if (retained.length) projectExclusiveRoles[key] = retained;
  }
  const projectRoleTeams = { ...state.projectRoleTeams };
  const projectExtraRoles: Record<string, string[]> = {};
  // 转为专属后撤销历史单选，避免解除专属时静默恢复旧授权。
  for (const [key, names] of Object.entries(state.projectExtraRoles ?? {})) {
    const retained = names.filter((name) => !restricted.has(name));
    if (retained.length) projectExtraRoles[key] = retained;
  }
  // 由普通团队改为专属时，历史团队勾选不能自动授予专属角色。
  const converted = new Set(roleTeams.filter((team) => team.exclusive).map((team) => team.id));
  for (const [key, ids] of Object.entries(projectRoleTeams)) {
    if (!ids.some((id) => converted.has(id))) continue;
    const remaining = ids.filter((id) => !converted.has(id));
    if (remaining.length) projectRoleTeams[key] = remaining;
    else delete projectRoleTeams[key];
  }
  return { ...state, roleTeams, projectRoleTeams, projectExtraRoles, projectExclusiveRoles };
}

export function updateRoleTeam(state: AgentsStateFile, params: RoleTeamMutation): AgentsStateFile {
  const teams = state.roleTeams;
  if (params.type === "exclusive" || params.type === "individual") {
    const exclusive = params.type === "exclusive";
    const key = params.workspaceIdentity?.trim() || params.workspacePath;
    const allowed = exclusiveRoleNames(teams);
    if (
      !key?.trim() ||
      !Array.isArray(params.roles) ||
      params.roles.some(
        (name) =>
          typeof name !== "string" ||
          !name.trim() ||
          isCoreBuiltInSubagentName(name) ||
          name !== name.trim().toLowerCase() ||
          allowed.has(name) !== exclusive,
      )
    )
      throw new Error("Invalid project roles");
    const field = exclusive ? "projectExclusiveRoles" : "projectExtraRoles";
    const selections = { ...state[field] };
    // 多窗口编辑时，旧清单不得恢复其他窗口刚刚撤销的项目权限。
    const current = new Set(selections[key] ?? []);
    const expected = params.expectedRoles;
    if (
      expected !== undefined &&
      (!Array.isArray(expected) ||
        new Set(expected).size !== current.size ||
        expected.some((name) => !current.has(name)))
    )
      throw new Error(exclusive ? "Exclusive role conflict" : "Individual role conflict");
    if (params.roles.length) selections[key] = [...new Set(params.roles)];
    else delete selections[key];
    return { ...state, [field]: selections };
  }
  if (params.type === "select") {
    const key = params.workspaceIdentity?.trim() || params.workspacePath;
    if (!key?.trim()) throw new Error("Workspace path required");
    if (
      !Array.isArray(params.teamIds) ||
      params.teamIds.some((id) => !teams.some((team) => !team.exclusive && team.id === id))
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
    if (!extras.length) delete projectExtraRoles[key];
    else projectExtraRoles[key] = [...new Set(extras.map((name) => name.trim().toLowerCase()))];
    return { ...state, projectRoleTeams, projectExtraRoles };
  }
  if (params.type === "delete")
    return replaceTeams(
      state,
      teams.filter((team) => team.id !== params.id),
    );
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
  const exclusive = params.exclusive ?? teams.find((team) => team.id === params.id)?.exclusive;
  if (exclusive !== undefined && typeof exclusive !== "boolean")
    throw new Error("Invalid team scope");
  const next = {
    id: params.id ?? randomUUID(),
    name,
    roles,
    ...(exclusive ? { exclusive: true } : {}),
  };
  return replaceTeams(
    state,
    params.id === undefined
      ? [...teams, next]
      : teams.map((team) => (team.id === next.id ? next : team)),
  );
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
  isolatedNames: string[],
) {
  const key = params.workspaceIdentity?.trim() || params.workspacePath;
  const roles = state.unavailable
    ? new Set<string>()
    : params.mode === "allRuntimeScopes"
      ? resolveTeamRoles(state, params.workspacePath, params.workspaceIdentity, isolatedNames)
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
    projectExclusiveRoles: state.projectExclusiveRoles,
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
    if (
      (state.projectRoleTeams[workspace]?.length || state.projectExtraRoles?.[workspace]?.length) &&
      roles?.has(before)
    ) {
      const extras = (state.projectExtraRoles ??= {});
      extras[workspace] = replaceName([...(extras[workspace] ?? []), before]);
    }
  } else {
    for (const [key, names] of Object.entries(state.projectExclusiveRoles ?? {}))
      state.projectExclusiveRoles![key] = replaceName(names);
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

/**
 * 删除自定义角色文件后同步清理残留引用：
 * - 覆写内置角色的副本删除后会回落内置角色，因此保留团队与项目角色名单，仅清理该用户副本的禁用态与专属模型规则。
 * - 纯自定义角色无同名后备时清理团队成员、项目单独角色、项目专属授权及模型方案中的精确规则引用，
 *   防止残留幽灵角色把项目锁死为空集合，也防止日后新建同名隔离角色时被历史残留静默授权。
 */
export function removeDeletedRoleReferences(
  state: AgentsStateFile,
  params: {
    agentId: string;
    roleName?: string;
    scope: "user" | "workspace";
    workspaceKey?: string;
    hasRemainingSameNameRole?: boolean;
  },
): AgentsStateFile {
  const disabledSet = new Set(state.disabledAgentIds);
  disabledSet.delete(params.agentId);

  const match = /^user:(user|workspace):(.+)$/u.exec(params.agentId);
  const normalizedRoleName = (params.roleName ?? match?.[2] ?? "").trim().toLowerCase();
  const keepRoleNameBindings =
    !normalizedRoleName ||
    isBuiltInSpecialistRoleName(normalizedRoleName) ||
    params.hasRemainingSameNameRole === true;

  let roleTeams = state.roleTeams;
  let projectExtraRoles = state.projectExtraRoles;
  let projectExclusiveRoles = state.projectExclusiveRoles;

  if (!keepRoleNameBindings) {
    const stripRole = (names: readonly string[]) =>
      names.filter((item) => item.trim().toLowerCase() !== normalizedRoleName);
    const pruneRecord = (
      record: Record<string, string[]> | undefined,
      onlyKey?: string,
    ): Record<string, string[]> | undefined => {
      if (!record) return undefined;
      const next: Record<string, string[]> = {};
      for (const [key, names] of Object.entries(record)) {
        const retained = onlyKey !== undefined && key !== onlyKey ? names : stripRole(names);
        if (retained.length > 0) next[key] = retained;
      }
      return Object.keys(next).length > 0 ? next : undefined;
    };

    if (params.scope === "workspace") {
      if (params.workspaceKey) {
        projectExtraRoles = pruneRecord(projectExtraRoles, params.workspaceKey);
        projectExclusiveRoles = pruneRecord(projectExclusiveRoles, params.workspaceKey);
      }
    } else {
      roleTeams = roleTeams.map((team) => ({
        ...team,
        roles: stripRole(team.roles),
      }));
      projectExtraRoles = pruneRecord(projectExtraRoles);
      projectExclusiveRoles = pruneRecord(projectExclusiveRoles);
    }
  }

  const nextModelPlans = structuredClone(state.modelPlans);
  if (params.scope === "user" || !params.workspaceKey) {
    delete nextModelPlans.inherit[params.agentId];
  }
  for (const plan of nextModelPlans.plans) {
    if (
      params.scope === "workspace" &&
      params.workspaceKey &&
      nextModelPlans.projects[params.workspaceKey] !== plan.id
    ) {
      continue;
    }
    const hasRule = Boolean(plan.roleRules && Object.hasOwn(plan.roleRules, params.agentId));
    const hasMigrated = Boolean(plan.migratedProfileIds?.includes(params.agentId));
    if (!hasRule && !hasMigrated) continue;
    if (
      params.scope === "workspace" &&
      params.workspaceKey &&
      Object.values(nextModelPlans.projects).filter((id) => id === plan.id).length > 1
    ) {
      // 共享方案中的工作区同名规则可能仍被其他工作区使用，与改名一致不越界修改其他工作区。
      continue;
    }
    if (hasRule && plan.roleRules) {
      delete plan.roleRules[params.agentId];
    }
    if (hasMigrated && plan.migratedProfileIds) {
      plan.migratedProfileIds = plan.migratedProfileIds.filter((id) => id !== params.agentId);
    }
    plan.revision = (plan.revision ?? 0) + 1;
  }

  return {
    ...state,
    disabledAgentIds: [...disabledSet].sort(),
    roleTeams,
    projectExtraRoles,
    projectExclusiveRoles,
    modelPlans: nextModelPlans,
  };
}
