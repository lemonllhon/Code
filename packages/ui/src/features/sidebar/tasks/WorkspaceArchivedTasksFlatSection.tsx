import { ArchivedSidebarRow } from "@/features/sidebar/tree/ArchivedSidebarRow.js";
import { taskProjectOwner } from "@/features/sidebar/tree/sidebarReferences.js";
import type { SelectSidebarTask } from "@/features/app-shell/layout/types.js";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { taskSidebarRef } from "@/features/sidebar/model/sidebarOrganization.js";
import { useEffect, useMemo, useState } from "react";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useGlobalTaskList } from "@/features/sidebar/hooks/useGlobalTaskList.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { logger } from "@/shared/lib/logger.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { buildTaskWorkspaceKey } from "@/features/sidebar/model/taskQueryCache.js";
import { applyTaskQueryCacheMutation } from "@/features/sidebar/store/taskQueryCacheStore.js";
import { finalizePermanentTaskDeletion } from "@/features/sidebar/hooks/usePermanentTaskDeletion.js";
import { PermanentTaskDeleteDescription } from "./PermanentTaskDeleteDescription.js";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import { toast } from "@/components/ui/toast.js";
import { TaskListRemoteSyncHint } from "./TaskListRemoteSyncHint.js";
import { TaskListLoadingHint } from "./TaskListLoadingHint.js";
import { buildWorkspaceServiceLookup } from "@/features/app-shell/model/workspaceServiceResolver.js";
import { DeleteAllArchivedTasksButton } from "./DeleteAllArchivedTasksButton.js";
import type { LCodeTaskMeta } from "@lcode/shared";

export function WorkspaceArchivedTasksFlatSection({
  workspaceTabs,
  activeWorkspacePath,
  activeWorkspaceIdentity,
  activeTaskId,
  sortBy,
  actionsContainer,
  onSelectTask,
  taskFilter,
  onDeleteActionChange,
  onRefreshActionChange,
}: {
  workspaceTabs: WorkspaceTabState[];
  activeWorkspacePath: string;
  activeWorkspaceIdentity?: string;
  activeTaskId: string | null;
  sortBy: "created" | "updated";
  taskFilter?: (task: LCodeTaskMeta) => boolean;
  onDeleteActionChange?: (action: { run(): void; enabled: boolean } | null) => void;
  onRefreshActionChange?: (action: (() => Promise<void>) | null) => void;
  actionsContainer?: HTMLElement | null;
  onSelectTask: SelectSidebarTask;
}) {
  const { intl } = useLCodeIntl();
  const sidebarText = useSidebarText();
  const confirmDialog = useConfirmDialog();
  const organization = useSidebarOrganization();
  const baseServices = useBaseWorkspaceServices();
  const sessionsById = useRemoteWorkspaceSessionStore((state) => state.sessionsById);
  const sessionIdByWorkspaceIdentity = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspaceIdentity,
  );
  const sessionIdByWorkspacePath = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspacePath,
  );
  const serviceResolverState = useMemo(
    () => ({
      sessionsById,
      sessionIdByWorkspaceIdentity,
      sessionIdByWorkspacePath,
    }),
    [sessionIdByWorkspaceIdentity, sessionIdByWorkspacePath, sessionsById],
  );
  const [showAllTasks, setShowAllTasks] = useState(false);
  const [deletingTaskKeys, setDeletingTaskKeys] = useState<Set<string>>(() => new Set());
  const collapsedLimit = 20;
  const workspaceLabelByKey = useMemo(
    () =>
      new Map(
        workspaceTabs.map(
          (tab) =>
            [
              buildTaskWorkspaceKey(tab.workspacePath, tab.workspaceIdentity),
              tab.label || getPathLeaf(tab.workspacePath),
            ] as const,
        ),
      ),
    [workspaceTabs],
  );

  const workspaceServiceLookup = useMemo(
    () => buildWorkspaceServiceLookup(workspaceTabs, baseServices, serviceResolverState),
    [baseServices, serviceResolverState, workspaceTabs],
  );
  const activeWorkspaceKey = buildTaskWorkspaceKey(activeWorkspacePath, activeWorkspaceIdentity);
  const {
    items: queriedItems,
    total: queriedTotal,
    loading,
    syncingRemoteWorkspaces,
    refresh,
  } = useGlobalTaskList({
    kind: "archived",
    workspaceTabs,
    sortBy,
    searchQuery: "",
    // 批量删除的选择集必须覆盖当前分类的完整行集合，不能被折叠上限截断；
    // 侧栏分类视图本来就走全量查询，这里显式固定，避免无 taskFilter 时删不到折叠外的行。
    expanded: true,
    collapsedLimit,
  });
  const classifiedItems = taskFilter ? queriedItems.filter(taskFilter) : queriedItems;
  const items = showAllTasks ? classifiedItems : classifiedItems.slice(0, collapsedLimit);
  const total = taskFilter ? classifiedItems.length : queriedTotal;
  const canToggleExpanded = total > collapsedLimit;
  useEffect(() => {
    onRefreshActionChange?.(refresh);
    return () => onRefreshActionChange?.(null);
  }, [refresh, onRefreshActionChange]);

  return (
    <div>
      {/* 批量删除与列表同源：传当前分类已渲染的行，避免删除侧重新查询原始行而漏掉工作树会话。 */}
      <DeleteAllArchivedTasksButton
        onDeletionCompleted={(targets) => {
          if (targets.length)
            void organization?.run([{ type: "forget", entries: targets.map(taskSidebarRef) }], {
              reconcile: true,
            });
        }}
        onActionChange={onDeleteActionChange}
        visibleTasks={classifiedItems}
        actionsContainer={actionsContainer}
        count={total}
        disabled={loading || total === 0}
        workspaces={workspaceTabs.map((tab) => ({
          workspacePath: tab.workspacePath,
          workspaceIdentity: tab.workspaceIdentity,
          label: tab.label || getPathLeaf(tab.workspacePath),
          service: workspaceServiceLookup.get(
            buildTaskWorkspaceKey(tab.workspacePath, tab.workspaceIdentity),
          )?.services.lcodeTaskService,
        }))}
        onDeleted={(target) => finalizePermanentTaskDeletion({ task: target })}
        onRefresh={refresh}
      />
      {items.length === 0 ? (
        loading ? (
          <TaskListLoadingHint />
        ) : (
          <div className="px-3 py-2 text-ui-base text-foreground-subtle">
            {intl.formatMessage({ id: "taskList.noArchivedTasks" })}
          </div>
        )
      ) : null}
      <ul className="space-y-1 pb-4">
        {items.map((task) => {
          const workspaceServices = workspaceServiceLookup.get(
            buildTaskWorkspaceKey(task.workspacePath, task.workspaceIdentity),
          );
          const services = workspaceServices?.services;
          const workspaceKey = buildTaskWorkspaceKey(task.workspacePath, task.workspaceIdentity);
          const workspaceLabel =
            workspaceLabelByKey.get(workspaceKey) ?? getPathLeaf(task.workspacePath);
          const taskKey = `${workspaceKey}:${task.taskId}`;
          const restore = async () => {
            if (!services) return;
            try {
              const meta = await services.lcodeTaskService.unarchiveTask({
                taskId: task.taskId,
                workspacePath: task.workspacePath,
                ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
              });
              applyTaskQueryCacheMutation({
                previousTask: task,
                nextTask: meta,
                previousState: { pinned: false, archived: true },
                nextState: { pinned: false, archived: false },
              });
            } catch (error) {
              logger.error("[WorkspaceArchivedTasksFlatSection] unarchive failed", error);
            }
          };
          const remove = async () => {
            if (!services) return;
            const displayTitle =
              task.title?.trim() ||
              intl.formatMessage({
                id: task.forkedFromTaskId ? "taskList.forkedUntitled" : "taskList.untitled",
              });
            const confirmed = await confirmDialog({
              title: sidebarText("deleteTaskTitle"),
              description: <PermanentTaskDeleteDescription title={displayTitle} />,
              confirmLabel: sidebarText("deleteTaskConfirm"),
              confirmVariant: "destructive",
            });
            if (!confirmed) return;
            const currentSource = buildWorkspaceServiceLookup(
              workspaceTabs,
              baseServices,
              useRemoteWorkspaceSessionStore.getState(),
            ).get(workspaceKey);
            if (!currentSource) return;
            setDeletingTaskKeys((current) => new Set(current).add(taskKey));
            try {
              await currentSource.services.lcodeTaskService.deleteTask({
                taskId: task.taskId,
                workspacePath: task.workspacePath,
                ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
                purgeHistory: true,
                purgeCliSession: true,
              });
              finalizePermanentTaskDeletion({ task, organization });
            } catch (error) {
              logger.error("[WorkspaceArchivedTasksFlatSection] delete failed", error);
              toast(sidebarText("deleteTaskFailed"));
            } finally {
              setDeletingTaskKeys((current) => {
                const next = new Set(current);
                next.delete(taskKey);
                return next;
              });
            }
          };
          return (
            <ArchivedSidebarRow
              key={taskKey}
              task={task}
              label={workspaceLabel}
              active={workspaceKey === activeWorkspaceKey && task.taskId === activeTaskId}
              deleting={deletingTaskKeys.has(taskKey)}
              available={Boolean(workspaceServices)}
              sortBy={sortBy}
              open={() =>
                onSelectTask(
                  task.workspacePath,
                  task.taskId,
                  task.workspaceIdentity,
                  undefined,
                  undefined,
                  taskProjectOwner(task).localProjectId,
                )
              }
              restore={() => void restore()}
              remove={() => void remove()}
            />
          );
        })}
      </ul>
      {syncingRemoteWorkspaces ? <TaskListRemoteSyncHint /> : null}
      {canToggleExpanded ? (
        <div className="cursor-pointer pl-8.5 pb-4">
          <span
            className="text-ui-base text-foreground-subtlest hover:text-foreground-subtle"
            onClick={() => {
              setShowAllTasks((current) => !current);
            }}
          >
            {intl.formatMessage({
              id: showAllTasks ? "taskList.showLess" : "taskList.showMore",
            })}
          </span>
        </div>
      ) : null}
    </div>
  );
}
