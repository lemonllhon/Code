import { isProjectCombinationId, resolveWorkspaceKey, type LCodeTaskMeta } from "@lcode/shared";
import type { SessionConfigurationProject } from "@/features/settings/prompts-memory/hooks/useSessionConfigurationProjects.js";
import { sessionConfigurationProjectKey } from "@/features/settings/prompts-memory/hooks/useSessionConfigurationProjects.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import {
  getProjectSourceKind,
  type WorkspaceProjectMenuTab,
} from "@/features/sidebar/workspaceProjectMenu.js";

export interface ProjectManagementRow {
  key: string;
  name: string;
  paths: readonly string[];
  kind: "local" | "remote" | "mixed";
  state: "active" | "hidden" | "archived";
  target: WorkspaceProjectMenuTab;
  sessions: number | null;
  lastActiveAt: number | null;
  review?: "missing" | "idle";
  deviceLabel?: string;
  combination: boolean;
  offline?: boolean;
}

type ProjectScope = Pick<WorkspaceProjectMenuTab, "workspacePath" | "workspaceIdentity">;
const IDLE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;

export interface ProjectSessionBucket {
  items: readonly LCodeTaskMeta[];
  total: number;
  hasMore: boolean;
}

interface ProjectSessionSummary {
  count: number | null;
  lastActiveAt: number | null;
  hasRunning: boolean;
}

export function summarizeProjectSessions(
  buckets: readonly ProjectSessionBucket[],
  scope: ProjectScope,
  combinationId?: string,
): ProjectSessionSummary {
  // 工作区列表按来源身份分桶，同时查三个互斥分区。分页截断时仅保留已确认的运行状态。
  const complete = buckets.every(
    (bucket) => !bucket.hasMore && bucket.total <= bucket.items.length,
  );
  const key = resolveWorkspaceKey(scope);
  const sessions = new Set<string>();
  let lastActiveAt = 0;
  let hasRunning = false;
  for (const { items } of buckets) {
    for (const item of items) {
      const profile =
        item.projectCombinationId ??
        (isProjectCombinationId(item.executionSetRef?.projectId)
          ? item.executionSetRef?.projectId
          : undefined);
      if (resolveWorkspaceKey(item) !== key || profile !== combinationId) continue;
      sessions.add(item.taskId);
      lastActiveAt = Math.max(lastActiveAt, item.updatedAt || 0);
      hasRunning ||= item.status === "running";
    }
  }
  return {
    count: complete ? sessions.size : null,
    lastActiveAt: complete && lastActiveAt > 0 ? lastActiveAt : null,
    hasRunning,
  };
}

export function getProjectReviewReason(
  state: ProjectManagementRow["state"],
  missing: boolean,
  workspaceBusy: boolean,
  summary: ProjectSessionSummary | null,
  now: number,
): ProjectManagementRow["review"] {
  if (state === "archived" || workspaceBusy || summary?.hasRunning) return undefined;
  if (missing) return "missing";
  if (summary?.lastActiveAt && now - summary.lastActiveAt >= IDLE_AFTER_MS) return "idle";
  return undefined;
}

export function buildProjectManagementRow(
  project: SessionConfigurationProject,
  remoteSessionId: string | undefined,
): ProjectManagementRow {
  const { definition, label, workspacePath, workspaceIdentity, remoteTarget, localProjectId } =
    project;
  const kind = definition
    ? getProjectSourceKind(definition)
    : workspaceIdentity
      ? "remote"
      : "local";
  const combination = isProjectCombinationId(localProjectId);
  const paths = [
    ...new Set([
      ...(definition?.sourceFolderPaths ?? [workspacePath]),
      ...(definition?.members?.map(({ path }) => path) ?? []),
    ]),
  ];
  return {
    key: sessionConfigurationProjectKey(project),
    name: label,
    paths,
    kind,
    state: definition?.archivedAt ? "archived" : definition?.sidebarHiddenAt ? "hidden" : "active",
    target: {
      label,
      workspacePath,
      workspaceIdentity,
      remoteSessionId,
      remoteTarget,
      localProjectId,
      projectSourceKind: kind,
      archivedAt: definition?.archivedAt,
    },
    combination,
    sessions: null,
    lastActiveAt: null,
    deviceLabel: remoteTarget ? formatRemoteWorkspaceTargetSubtitle(remoteTarget) : undefined,
    offline: Boolean(workspaceIdentity && !remoteSessionId),
  };
}
