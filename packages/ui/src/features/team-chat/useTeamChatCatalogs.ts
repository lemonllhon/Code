import { useEffect, useMemo, useState } from "react";
import type {
  AgentSummary,
  ModelSelection,
  ParseQuickTeamRoleCandidate,
  SkillSummary,
} from "@lcode/shared";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { logger } from "@/shared/lib/logger.js";
import type { TeamRoleTemplate } from "./teamChatModels.js";

export interface TeamSkillOption {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

export interface TeamChatCatalogs {
  readonly extraRoles: readonly TeamRoleTemplate[];
  readonly quickRoleCandidates: readonly ParseQuickTeamRoleCandidate[];
  readonly availableSkills: readonly TeamSkillOption[];
}

function agentToTemplate(agent: AgentSummary): TeamRoleTemplate {
  const disallowed = agent.disallowedTools ?? [];
  const readOnly = disallowed.includes("Edit") || disallowed.includes("Write");
  const resolvedModel: ModelSelection | undefined =
    agent.modelSelectionOverride ?? agent.modelSelection ?? agent.defaultModelSelection;
  return {
    roleName: agent.name,
    displayName: agent.name,
    avatar: agent.name.slice(0, 1) || "R",
    color: agent.color ?? "indigo",
    readOnly,
    ...(agent.systemPrompt ? { systemPrompt: agent.systemPrompt } : {}),
    ...(resolvedModel ? { defaultModelSelection: resolvedModel } : {}),
    ...(agent.skills?.length ? { skills: agent.skills } : {}),
  };
}

function agentToQuickCandidate(agent: AgentSummary): ParseQuickTeamRoleCandidate {
  const disallowed = agent.disallowedTools ?? [];
  const readOnly = disallowed.includes("Edit") || disallowed.includes("Write");
  const resolvedModel: ModelSelection | undefined =
    agent.modelSelectionOverride ?? agent.modelSelection ?? agent.defaultModelSelection;
  return {
    roleName: agent.name,
    displayName: agent.name,
    readOnly,
    ...(agent.color ? { color: agent.color } : {}),
    ...(resolvedModel ? { defaultModelSelection: resolvedModel } : {}),
    ...(agent.skills?.length ? { skills: agent.skills } : {}),
  };
}

export function useTeamChatCatalogs(
  workspacePath?: string,
  workspaceIdentity?: string,
): TeamChatCatalogs {
  const baseServices = useBaseWorkspaceServices();
  const [agents, setAgents] = useState<readonly AgentSummary[]>([]);
  const [skills, setSkills] = useState<readonly SkillSummary[]>([]);

  useEffect(() => {
    let disposed = false;
    const targetPath = workspacePath?.trim() || "";

    const loadAgents = async () => {
      if (!baseServices.subagentsService?.list || !targetPath) return;
      try {
        const res = await baseServices.subagentsService.list({
          workspacePath: targetPath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
        });
        if (disposed) return;
        const merged = [
          ...(res.agents ?? []),
          ...(res.userAgents ?? []),
          ...(res.pluginAgents ?? []),
        ];
        const byName = new Map<string, AgentSummary>();
        for (const item of merged) {
          if (!item?.name) continue;
          if (!byName.has(item.name)) byName.set(item.name, item);
        }
        setAgents([...byName.values()]);
      } catch (error) {
        logger.warn("[TeamChat] subagentsService.list failed", error);
      }
    };

    const loadSkills = async () => {
      if (!baseServices.skillsService?.list || !targetPath) return;
      try {
        const res = await baseServices.skillsService.list({
          workspacePath: targetPath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
        });
        if (disposed) return;
        setSkills((res.skills ?? []).filter((s) => s.enabled !== false));
      } catch (error) {
        logger.warn("[TeamChat] skillsService.list failed", error);
      }
    };

    void loadAgents();
    void loadSkills();
    return () => {
      disposed = true;
    };
  }, [baseServices.skillsService, baseServices.subagentsService, workspaceIdentity, workspacePath]);

  const extraRoles = useMemo(() => agents.map(agentToTemplate), [agents]);
  const quickRoleCandidates = useMemo(() => agents.map(agentToQuickCandidate), [agents]);
  const availableSkills = useMemo<TeamSkillOption[]>(
    () =>
      skills.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
      })),
    [skills],
  );

  return { extraRoles, quickRoleCandidates, availableSkills };
}
