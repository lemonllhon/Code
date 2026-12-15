import { useCallback, useEffect, useRef, useState } from "react";
import {
  findProjectDefinition,
  isProjectCombinationId,
  lspWorkspaceStatusSchema,
  projectContextForDefinition,
  type LspWorkspaceStatus,
  type ProjectDefinition,
} from "@lcode/shared";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { useBaseWorkspaceServices } from "./useWorkspaceServices.js";
import { useSettings } from "./useSettingService.js";

export function lspProjectMembers(tab: WorkspaceTabState, project?: ProjectDefinition) {
  if (
    tab.workspacePurpose === "conversation" ||
    tab.availability === "unavailable-local-directory" ||
    project?.archivedAt
  )
    return [];
  const remote = Boolean(
    tab.workspaceIdentity?.trim() || tab.remoteSessionId || tab.remoteTarget || tab.remoteHistoryId,
  );
  if (!project) {
    // 来源组合已失效时，不能按主目录回退到另一个项目。
    if (isProjectCombinationId(tab.localProjectId)) return [];
    return [{ id: tab.id, label: "", workspacePath: tab.workspacePath, remote }];
  }
  return projectContextForDefinition(project, tab).members.map((member) => ({
    id: member.memberId,
    label: member.label,
    workspacePath: member.workspacePath,
    remote: Boolean(
      member.workspaceIdentity?.trim() ||
      member.source?.kind === "remote" ||
      (remote && member.source?.kind !== "local"),
    ),
  }));
}

export function useLspProjectMembers(tab?: WorkspaceTabState) {
  const base = useBaseWorkspaceServices();
  const { settings } = useSettings(base);
  if (!tab || !settings) return [];
  const project = findProjectDefinition(
    settings.projectDefinitions?.projects ?? settings.localProjects,
    tab.workspacePath,
    tab.workspaceIdentity,
    tab.localProjectId,
  );
  return lspProjectMembers(tab, project);
}

export interface LocalLspProjectGroup {
  id: string;
  name: string;
  isCurrent: boolean;
  members: ReturnType<typeof lspProjectMembers>;
}

export function useAllLocalLspProjects(currentTab?: WorkspaceTabState): LocalLspProjectGroup[] {
  const base = useBaseWorkspaceServices();
  const { settings } = useSettings(base);
  if (!currentTab || !settings) return [];
  const definitions: readonly ProjectDefinition[] =
    settings.projectDefinitions?.projects ?? settings.localProjects ?? [];
  const currentDefinition = findProjectDefinition(
    definitions,
    currentTab.workspacePath,
    currentTab.workspaceIdentity,
    currentTab.localProjectId,
  );
  const groups: LocalLspProjectGroup[] = [];
  for (const project of definitions) {
    if (project.archivedAt || project.workspaceIdentity?.trim()) continue;
    const syntheticTab: WorkspaceTabState = {
      id: `lsp-project:${project.id}`,
      kind: "workspace",
      workspacePath: project.primaryFolderPath,
      label: project.name,
      localProjectId: project.id,
    };
    const members = lspProjectMembers(syntheticTab, project);
    if (!members.some((member) => !member.remote)) continue;
    groups.push({
      id: project.id,
      name: project.name,
      isCurrent: currentDefinition?.id === project.id,
      members,
    });
  }
  return groups.sort((left, right) => Number(right.isCurrent) - Number(left.isCurrent));
}

const empty: ReadonlyMap<string, LspWorkspaceStatus> = new Map();

export type LspWorkspaceStatusesPhase = "unsupported" | "loading" | "ready" | "error";

export function useLspWorkspaceStatuses(workspacePaths: readonly string[]) {
  const { settingService } = useBaseWorkspaceServices();
  const supportsLiveStatuses = typeof settingService.getLspWorkspaceStatuses === "function";
  const key = JSON.stringify([...new Set(workspacePaths)]);
  const sequence = useRef(0);
  const [result, setResult] = useState<{
    owner: typeof settingService;
    key: string;
    phase: "ready" | "error";
    statuses: typeof empty;
  }>();
  const refresh = useCallback((): Promise<ReadonlyMap<string, LspWorkspaceStatus> | undefined> => {
    const paths: string[] = JSON.parse(key);
    if (!paths.length || !settingService.getLspWorkspaceStatuses) return Promise.resolve(undefined);
    const request = ++sequence.current;
    async function read(): Promise<ReadonlyMap<string, LspWorkspaceStatus> | undefined> {
      const statuses = new Map<string, LspWorkspaceStatus>();
      for (let index = 0; index < paths.length; index += 512) {
        const batch = paths.slice(index, index + 512);
        const response = await settingService.getLspWorkspaceStatuses?.({ workspacePaths: batch });
        if (request !== sequence.current) return undefined;
        response?.forEach((entry, i) => {
          const parsed = lspWorkspaceStatusSchema.safeParse(entry);
          if (parsed.success && parsed.data.workspacePath === batch[i])
            statuses.set(parsed.data.workspacePath, parsed.data);
        });
      }
      setResult({ owner: settingService, key, phase: "ready", statuses });
      return statuses;
    }
    return read().catch(() => {
      if (sequence.current === request)
        setResult({ owner: settingService, key, phase: "error", statuses: empty });
      return undefined;
    });
  }, [key, settingService]);
  useEffect(() => {
    if (key === "[]" || !supportsLiveStatuses) return;
    let subscription: { dispose(): void } | undefined;
    try {
      subscription = settingService.onDynamicLspWorkspaceStatusesChanged?.()(() => {
        void refresh();
      });
    } catch {
      // 旧 Host 没有失效事件，打开详情时仍可读取快照。
    }
    void refresh();
    return () => {
      sequence.current++;
      subscription?.dispose();
    };
  }, [key, refresh, settingService, supportsLiveStatuses]);
  const matched = result?.key === key && result.owner === settingService ? result : undefined;
  const livePhase: LspWorkspaceStatusesPhase = !supportsLiveStatuses
    ? "unsupported"
    : (matched?.phase ?? "loading");
  return {
    statuses: matched ? matched.statuses : empty,
    livePhase,
    refresh,
  };
}
