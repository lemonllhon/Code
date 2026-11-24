import { useEffect, useState } from "react";
import {
  resolveWorkspaceKey,
  type ExecutionSetSnapshot,
  type GitRepositorySummary,
} from "@lcode/shared";
import { useServices } from "./useServices.js";
import { useWorkspaceServices } from "./useWorkspaceServices.js";
import { getErrorMessage } from "@/lib/errorMessage.js";

export function useProjectWorksetTargets(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  projectId: string,
  remoteSessionId?: string,
) {
  const services = useWorkspaceServices(
    workspacePath || undefined,
    remoteSessionId,
    workspaceIdentity,
  );
  const { projectExecutionSetService: service } = services;
  const scope = resolveWorkspaceKey({ workspacePath, workspaceIdentity });
  const key = JSON.stringify([scope, projectId]);
  const [state, setState] = useState<{
    key: string;
    sets: ExecutionSetSnapshot[];
    error?: string;
  }>();
  useEffect(() => {
    if (!projectId || !service) return;
    let active = true;
    const refresh = async () => {
      try {
        const { memberWorktreeChoices } = await service.capabilities();
        const sets = memberWorktreeChoices
          ? await service.list({ workspacePath, workspaceIdentity })
          : [];
        if (active)
          setState({
            key,
            sets: sets.filter(
              (set) =>
                set.status === "ready" &&
                !set.deletion &&
                !set.deletedAt &&
                set.projectContext.projectId === projectId &&
                resolveWorkspaceKey(set.origin) === scope,
            ),
          });
      } catch (error) {
        if (active) setState({ key, sets: [], error: getErrorMessage(error) });
      }
    };
    void refresh();
    return () => {
      active = false;
    };
  }, [key, projectId, scope, service, workspaceIdentity, workspacePath]);
  const current = state?.key === key ? state : undefined;
  return { services, sets: current?.sets ?? [], error: current?.error };
}

export function useProjectMemberGitSummary(workspacePath: string, workspaceIdentity?: string) {
  const { gitService } = useServices();
  const key = resolveWorkspaceKey({ workspacePath, workspaceIdentity });
  const [state, setState] = useState<{ key: string; summary: GitRepositorySummary }>();
  useEffect(() => {
    let active = true;
    void gitService.getRepositorySummary({ workspacePath, workspaceIdentity }).then(
      (summary) => {
        if (active) setState({ key, summary });
      },
      () => {
        if (active) setState(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [gitService, key, workspaceIdentity, workspacePath]);
  return state?.key === key ? state.summary : undefined;
}
