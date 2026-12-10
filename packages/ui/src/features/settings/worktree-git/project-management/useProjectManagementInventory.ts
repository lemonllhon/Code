import { useEffect, useMemo, useState } from "react";
import { resolveWorkspaceKey } from "@lcode/shared";
import type { IServiceAccessor } from "@lcode/services";
import { useShallow } from "zustand/react/shallow";
import { resolveSessionConfigurationProjects } from "@/features/settings/prompts-memory/hooks/useSessionConfigurationProjects.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { resolveWorkspaceServices } from "@/features/app-shell/model/workspaceServiceResolver.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { hasRunningWorkspaceTask } from "@/features/conversation/store/lcodeSessionStoreSelectors.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import {
  buildProjectManagementRow,
  getProjectReviewReason,
  summarizeProjectSessions,
  type ProjectManagementRow,
  type ProjectSessionBucket,
} from "./projectManagementInventory.js";

const ACTIVITY_LIMIT = 100;

type Scope = Pick<
  ProjectManagementRow["target"],
  "workspacePath" | "workspaceIdentity" | "remoteSessionId"
>;
interface QueryTarget {
  scope: Scope;
  services: IServiceAccessor;
  key: string;
}
interface ReadFacts {
  missing: boolean;
  buckets: ProjectSessionBucket[] | null;
}

async function readFolderMissing(
  services: IServiceAccessor,
  workspacePath: string,
): Promise<boolean> {
  try {
    const path = await services.fileService.stat({ path: workspacePath });
    return path.type !== "directory";
  } catch (error) {
    // 旧 Host 可能只返回文本。权限错误与连接失败都保持未知，避免错误提示项目可清理。
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    );
  }
}

async function readScopeFacts({ services, scope }: QueryTarget): Promise<ReadFacts> {
  const [missing, buckets] = await Promise.all([
    readFolderMissing(services, scope.workspacePath),
    Promise.all(
      (["timeline", "pinned", "archived"] as const).map(async (kind) =>
        services.lcodeTaskService.listTaskList({
          kind,
          workspaceScopes: [scope],
          sortBy: "updated",
          limit: ACTIVITY_LIMIT,
        }),
      ),
    ).catch(() => null),
  ]);
  return { missing, buckets };
}

export function useProjectManagementInventory() {
  const base = useBaseWorkspaceServices();
  const { settings, loading, error, refresh } = useSettings(base);
  const sessionsById = useRemoteWorkspaceSessionStore((state) => state.sessionsById);
  const sessionIdByWorkspaceIdentity = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspaceIdentity,
  );
  const [factsRead, setFactsRead] = useState<{
    plan: typeof plan;
    results: ReadonlyMap<string, ReadFacts>;
  }>();
  const plan = useMemo(() => {
    const registry = { sessionsById, sessionIdByWorkspaceIdentity, sessionIdByWorkspacePath: {} };
    const projects = resolveSessionConfigurationProjects({
      settings,
      // 项目管理只读取已登记入口，避免临时工作树混入项目和触发工作树健康探测。
      workspaceTabs: [],
      worktreeEntries: [],
      sessionsById,
      sessionIdByWorkspaceIdentity,
      includeArchived: true,
      includeRuntimeOnly: false,
    });
    const queries = new Map<string, QueryTarget>();
    const rows = projects.map((project) => {
      // 历史里的 attachment 可能已换代。解析统计目标时始终从实时 identity 注册表获取。
      const resolved = resolveWorkspaceServices(
        { ...project, remoteSessionId: undefined },
        base,
        registry,
      );
      const row = buildProjectManagementRow(project, resolved?.remoteSessionId);
      const { workspacePath, workspaceIdentity, remoteSessionId } = row.target;
      const scope = { workspacePath, workspaceIdentity, remoteSessionId };
      const key = resolveWorkspaceKey(scope);
      if (resolved && !queries.has(key))
        queries.set(key, { scope, services: resolved.services, key });
      return row;
    });
    return { rows, queries: Array.from(queries.values()) };
  }, [base, sessionsById, sessionIdByWorkspaceIdentity, settings]);

  useEffect(() => {
    let active = true;
    const results = new Map<string, ReadFacts>();
    let next = 0;
    // 管理页可能列出许多目录。限制并发，同路径的项目组合复用来源读取。
    async function readQueued() {
      while (active && next < plan.queries.length) {
        const target = plan.queries[next++]!;
        const reference = await readScopeFacts(target);
        if (!active) return;
        results.set(target.key, reference);
        setFactsRead({ plan, results: new Map(results) });
      }
    }
    for (let index = 0; index < Math.min(plan.queries.length, 3); index++) void readQueued();
    return () => {
      active = false;
    };
  }, [plan]);

  const busyKeys = useLCodeSessionStore(
    useShallow((state) =>
      plan.queries.flatMap(({ key }) => {
        // 必须使用严格身份桶，否则同路径的本地任务会覆盖远端的复核状态。
        const workspace = state.workspaces[key];
        return workspace && hasRunningWorkspaceTask(workspace) ? [key] : [];
      }),
    ),
  );
  const rows = useMemo(() => {
    const currentFacts = factsRead?.plan === plan ? factsRead.results : undefined;
    const now = Date.now();
    const busy = new Set(busyKeys);
    return plan.rows.map((row): ProjectManagementRow => {
      const key = resolveWorkspaceKey(row.target);
      const facts = currentFacts?.get(key);
      const summary = facts?.buckets
        ? summarizeProjectSessions(
            facts.buckets,
            row.target,
            row.combination ? row.target.localProjectId : undefined,
          )
        : null;
      return {
        ...row,
        sessions: summary?.count ?? null,
        lastActiveAt: summary?.lastActiveAt ?? null,
        review: getProjectReviewReason(
          row.state,
          facts?.missing ?? false,
          busy.has(key),
          summary,
          now,
        ),
      };
    });
  }, [busyKeys, factsRead, plan]);

  return { rows, loading, error, refresh };
}
