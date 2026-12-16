import type { RoleTeam, RoleTeamState } from "./subagents-types.js";

/** 旧配置缺少团队字段时提供可编辑预设。显式空数组表示用户已删除全部团队。 */
export function defaultRoleTeams(): RoleTeam[] {
  return [
    { id: "frontend", name: "前端开发", roles: ["ui_designer", "frontend", "reviewer", "tester"] },
    { id: "backend", name: "后端开发", roles: ["backend", "database", "reviewer", "tester"] },
    { id: "operations", name: "运维部署", roles: ["devops", "architect", "reviewer"] },
    {
      id: "design",
      name: "产品与设计",
      roles: ["product_manager", "ui_designer", "architect", "researcher"],
    },
    { id: "quality", name: "质量验证", roles: ["reviewer", "tester", "researcher"] },
  ];
}

function stringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.trim().length > 0)
  );
}

export function normalizeRoleTeamState(raw: Record<string, unknown>): RoleTeamState {
  const teams = raw.roleTeams ?? defaultRoleTeams();
  const extras = raw.projectExtraRoles;
  if (
    extras !== undefined &&
    (!extras ||
      typeof extras !== "object" ||
      Array.isArray(extras) ||
      !Object.values(extras).every(stringArray))
  )
    throw new Error("Invalid extra roles");
  const projects = raw.projectRoleTeams ?? {};
  if (
    !Array.isArray(teams) ||
    !teams.every(
      (team) =>
        team &&
        typeof team.id === "string" &&
        typeof team.name === "string" &&
        stringArray(team.roles),
    ) ||
    typeof projects !== "object" ||
    Array.isArray(projects) ||
    !Object.values(projects).every(stringArray)
  ) {
    throw new Error("Invalid role team configuration");
  }
  return {
    ...(extras ? { projectExtraRoles: Object.fromEntries(Object.entries(extras)) } : {}),
    roleTeams: teams,
    projectRoleTeams: Object.fromEntries(Object.entries(projects)),
  };
}

export function resolveTeamRoles(
  state: RoleTeamState,
  workspacePath: string,
  workspaceIdentity?: string,
): Set<string> | undefined {
  const key = workspaceIdentity?.trim() || workspacePath;
  const ids = Object.hasOwn(state.projectRoleTeams, key) ? state.projectRoleTeams[key] : undefined;
  if (!ids?.length) return undefined;
  // 删除团队后保留引用：空并集仍是限制，避免意外恢复全局权限。
  const selected = new Set(ids);
  const members = new Set(
    state.roleTeams
      .filter((team) => selected.has(team.id))
      .flatMap((team) => team.roles.map((role) => role.trim().toLowerCase())),
  );
  for (const name of state.projectExtraRoles?.[key] ?? []) members.add(name.trim().toLowerCase());
  return members;
}
