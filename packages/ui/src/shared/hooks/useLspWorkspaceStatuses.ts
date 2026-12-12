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

const empty: ReadonlyMap<string, LspWorkspaceStatus> = new Map();

export function useLspWorkspaceStatuses(workspacePaths: readonly string[]) {
  const { settingService } = useBaseWorkspaceServices();
  const key = JSON.stringify([...new Set(workspacePaths)]);
  const sequence = useRef(0);
  const [result, setResult] = useState<{
    owner: typeof settingService;
    key: string;
    statuses: typeof empty;
  }>();
  const refresh = useCallback(() => {
    const paths: string[] = JSON.parse(key);
    if (!paths.length) return;
    const request = ++sequence.current;
    async function read() {
      const statuses = new Map<string, LspWorkspaceStatus>();
      for (let index = 0; index < paths.length; index += 512) {
        const batch = paths.slice(index, index + 512);
        const response = await settingService.getLspWorkspaceStatuses?.({ workspacePaths: batch });
        if (request !== sequence.current) return;
        response?.forEach((entry, i) => {
          const parsed = lspWorkspaceStatusSchema.safeParse(entry);
          if (parsed.success && parsed.data.workspacePath === batch[i])
            statuses.set(parsed.data.workspacePath, parsed.data);
        });
      }
      setResult({ owner: settingService, key, statuses });
    }
    void read().catch(() => {
      if (sequence.current === request) setResult({ owner: settingService, key, statuses: empty });
    });
  }, [key, settingService]);
  useEffect(() => {
    if (key === "[]") return;
    let subscription: { dispose(): void } | undefined;
    try {
      subscription = settingService.onDynamicLspWorkspaceStatusesChanged?.()(refresh);
    } catch {
      // 旧 Host 没有失效事件，打开详情时仍可读取快照。
    }
    refresh();
    return () => {
      sequence.current++;
      subscription?.dispose();
    };
  }, [key, refresh, settingService]);
  return {
    statuses: result?.key === key && result.owner === settingService ? result.statuses : empty,
    refresh,
  };
}
