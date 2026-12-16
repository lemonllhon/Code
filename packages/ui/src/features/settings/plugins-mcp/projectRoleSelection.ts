import type { AgentSummary, RoleTeam } from "@lcode/shared";
import { resolveTeamRoles, teamAllowsRole } from "@lcode/shared/specialist-role-presets";

export function projectRoleSelection(
  agents: readonly AgentSummary[],
  teams: RoleTeam[],
  selected: string[],
  exclusiveRoles: string[],
  extraRoles: string[],
  key: string,
) {
  const roles = resolveTeamRoles(
    {
      roleTeams: teams,
      projectRoleTeams: { [key]: selected },
      projectExclusiveRoles: { [key]: exclusiveRoles },
      projectExtraRoles: { [key]: extraRoles },
    },
    key,
    undefined,
    agents.filter((agent) => agent.isolated).map((agent) => agent.name),
  );
  return agents.filter((agent) => agent.enabled && teamAllowsRole(roles, agent.name));
}
