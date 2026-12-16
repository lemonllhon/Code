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

function parseMembers(value: unknown): Record<string, string[]> | undefined {
  if (value === undefined) return undefined;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.values(value).every(stringArray)
  )
    throw new Error("Invalid project roles");
  return Object.fromEntries(Object.entries(value));
}

export function exclusiveRoleNames(teams: readonly RoleTeam[]) {
  return new Set(
    teams
      .filter((team) => team.exclusive)
      .flatMap((team) => team.roles.map((name) => name.trim().toLowerCase())),
  );
}

export function normalizeRoleTeamState(raw: Record<string, unknown>): RoleTeamState {
  const teams = raw.roleTeams ?? defaultRoleTeams();
  const extras = parseMembers(raw.projectExtraRoles);
  const exclusive = parseMembers(raw.projectExclusiveRoles);
  const projects = raw.projectRoleTeams ?? {};
  if (
    !Array.isArray(teams) ||
    !teams.every(
      (team) =>
        team &&
        typeof team.id === "string" &&
        typeof team.name === "string" &&
        (team.exclusive === undefined || typeof team.exclusive === "boolean") &&
        stringArray(team.roles),
    ) ||
    typeof projects !== "object" ||
    Array.isArray(projects) ||
    !Object.values(projects).every(stringArray)
  ) {
    throw new Error("Invalid role team configuration");
  }
  return {
    ...(extras ? { projectExtraRoles: extras } : {}),
    ...(exclusive ? { projectExclusiveRoles: exclusive } : {}),
    roleTeams: teams,
    projectRoleTeams: Object.fromEntries(Object.entries(projects)),
  };
}

const isolatedSuffix = ".isolated.md";

export function isolatedRoleName(fileName: string) {
  const lower = fileName.toLowerCase();
  return lower.endsWith(isolatedSuffix) ? lower.slice(0, -isolatedSuffix.length) : undefined;
}

export function roleFileName(name: string, isolated?: boolean) {
  return name.toLowerCase() + (isolated ? isolatedSuffix : ".md");
}

export function resolveTeamRoles(
  state: RoleTeamState,
  workspacePath: string,
  workspaceIdentity?: string,
  isolatedNames: readonly string[] = [],
): Pick<ReadonlySet<string>, "has"> | undefined {
  const key = workspaceIdentity?.trim() || workspacePath;
  const ids = Object.hasOwn(state.projectRoleTeams, key) ? state.projectRoleTeams[key] : undefined;
  // 专属优先，普通团队、额外成员与无团队的默认集合均不能绕过项目勾选。
  const restricted = exclusiveRoleNames(state.roleTeams);
  const grants = new Set(
    (state.projectExclusiveRoles?.[key] ?? [])
      .map((name) => name.trim().toLowerCase())
      .filter((name) => restricted.has(name)),
  );
  const extras = state.projectExtraRoles?.[key] ?? [];
  // 根因：此前仅判 !ids?.length && !extras.length，导致只在「项目专属」下勾选角色的项目仍混入全部默认普通角色。
  // 修复依据：仅当角色团队、单独角色与项目专属三者均未配置时才启用默认普通角色；任一有选择即仅启用所选并集。
  if (!ids?.length && !extras.length && !grants.size) {
    const isolated = new Set(isolatedNames.map((name) => name.trim().toLowerCase()));
    if (!restricted.size && !isolated.size) return undefined;
    return {
      has: (name: string) => {
        const normalized = name.trim().toLowerCase();
        return !restricted.has(normalized) && !isolated.has(normalized);
      },
    };
  }
  // 删除团队后保留引用：空并集仍是限制，避免意外恢复全局权限。
  const selected = new Set(ids);
  const members = new Set(
    state.roleTeams
      .filter((team) => !team.exclusive && selected.has(team.id))
      .flatMap((team) => team.roles.map((role) => role.trim().toLowerCase())),
  );
  for (const name of extras) members.add(name.trim().toLowerCase());
  for (const role of restricted) {
    if (grants.has(role)) members.add(role);
    else members.delete(role);
  }
  return members;
}
