import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { useVisibleWorkspaceMenuTabs } from "@/features/app-shell/hooks/useVisibleWorkspaceMenuTabs.js";
/**
 * ChatEmptyState — 对话为空时的空态展示组件
 *
 * 从 ChatView.tsx 拆出的 workspace 路径工具函数和空态下拉菜单组件。
 */
/* eslint-disable max-lines -- 空态工作区菜单集中维护本地、远程与会话 workspace 的筛选和切换交互，局部样式扩展需保持同一套语义。 */
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group.js";
import {
  ChevronDownIcon,
  Folder,
  FolderPlus,
  House,
  MessageCircle,
  SearchIcon,
  X,
} from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { hasRemoteWorkspaceIdentity } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import {
  TID_COMPOSER_PROJECT_DETACH,
  TID_COMPOSER_WORK_OUTSIDE_PROJECT,
  TID_COMPOSER_WORKSPACE_TRIGGER,
  resolveWorkspaceKey,
  isProjectCombinationId,
  type LocalProject,
  type LocalProjectCreateRequest,
  type RemoteTarget,
  type RemoteWorkspaceSessionEntry,
} from "@lcode/shared";
import { runUserActionAsync } from "@/shared/lib/userActionTelemetry.js";
import { logger } from "@/shared/lib/logger.js";
import { toast } from "@/components/ui/toast.js";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import { ChatEmptyCreateProjectDialog } from "./ChatEmptyCreateProjectDialog.js";
import { useProjectNavigationActions } from "@/features/sidebar/hooks/useProjectNavigationActions.js";
import { ProjectSourceIcon } from "@/features/sidebar/ProjectSourceIcon.js";
import {
  buildWorkspaceProjectMenuTabs,
  type WorkspaceProjectMenuTab,
} from "@/features/sidebar/workspaceProjectMenu.js";
import { isWorkspaceReferenceForLocalProject } from "@/features/sidebar/localProjectLifecycle.js";

// ---------------------------------------------------------------------------
// Workspace 路径工具函数
// ---------------------------------------------------------------------------

function inferWorkspaceHomePath(path: string) {
  const normalizedPath = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const homeMatch = normalizedPath.match(
    /^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)(?:\/|$)/,
  );
  return homeMatch?.[1] ?? null;
}

function getWorkspaceMenuTitle(path: string, homeLabel: string) {
  const normalizedPath = path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)$/.test(normalizedPath)) {
    return homeLabel;
  }

  return getPathLeaf(path);
}

function getWorkspaceListTitle(path: string, homeLabel: string) {
  const normalizedPath = path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)$/.test(normalizedPath)) {
    return getPathLeaf(path);
  }

  return getWorkspaceMenuTitle(path, homeLabel);
}

function getWorkspaceTriggerTitle(path: string, homeLabel: string) {
  const normalizedPath = path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)$/.test(normalizedPath)) {
    return getPathLeaf(path);
  }

  return getWorkspaceMenuTitle(path, homeLabel);
}

export type ChatEmptyWorkspaceMenuTab = WorkspaceProjectMenuTab;

function isWorkspaceMenuTabSelected(
  workspaceTab: ChatEmptyWorkspaceMenuTab,
  current: { workspacePath: string; workspaceIdentity?: string; localProjectId?: string },
): boolean {
  return (
    resolveWorkspaceKey(workspaceTab) === resolveWorkspaceKey(current) &&
    (!(
      isProjectCombinationId(workspaceTab.localProjectId) ||
      isProjectCombinationId(current.localProjectId)
    ) ||
      workspaceTab.localProjectId === current.localProjectId)
  );
}

// ---------------------------------------------------------------------------
// 空态组件
// ---------------------------------------------------------------------------

export function ChatEmptyWorkspacePreviewMenu({
  workspacePath,
  workspaceIdentity,
  workspaceTabs,
  localProjects = [],
  allowConversationWorkspaceSelection = true,
  allowConversationWorkspaceDetach = allowConversationWorkspaceSelection,
  onSelectWorkspace,
  onSelectConversationWorkspace,
  onCreateLocalProject,
  allowOpenWorkspace = true,
  containerClassName,
  triggerClassName,
  triggerIndicator,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  isWindowsDesktop?: boolean;
  workspaceTabs: ReadonlyArray<ChatEmptyWorkspaceMenuTab>;
  localProjects?: ReadonlyArray<LocalProject>;
  allowConversationWorkspaceSelection?: boolean;
  /** 是否显示项目 chip 的快捷脱离按钮；默认跟随非项目工作区选择能力。 */
  allowConversationWorkspaceDetach?: boolean;
  onSelectWorkspace: (workspaceTab: ChatEmptyWorkspaceMenuTab) => void;
  onSelectConversationWorkspace: () => void | Promise<void>;
  onCreateLocalProject?: (request: LocalProjectCreateRequest) => Promise<void>;
  allowOpenWorkspace?: boolean;
  allowRemoteWorkspace?: boolean;
  remoteWorkspaceSessions?: RemoteWorkspaceSessionEntry[];
  onConnectRemote: (options: RemoteTarget, requestId?: string) => Promise<string>;
  onSelectRemoteProject: (
    sessionId: string,
    path: string,
    localWorkspacePath?: string,
  ) => Promise<void>;
  onCancelRemoteProject: (sessionId: string) => Promise<void>;
  /** 调用方局部调整 workspace chip 外层视觉，不改变普通会话默认样式。 */
  containerClassName?: string;
  /** 调用方局部调整 workspace trigger 视觉，不改变普通会话默认样式。 */
  triggerClassName?: string;
  /** 调用方局部替换尾部 indicator；普通会话继续使用默认 Lucide chevron。 */
  triggerIndicator?: ReactNode;
}) {
  const { intl } = useLCodeIntl();
  const [createProjectDialogOpen, setCreateProjectDialogOpen] = useState(false);
  const [workspaceSearchQuery, setWorkspaceSearchQuery] = useState("");
  const navigateProject = useProjectNavigationActions();
  const sidebarText = useSidebarText();
  const projectMenuTabs = useMemo(
    () => buildWorkspaceProjectMenuTabs({ localProjects, workspaceTabs }),
    [localProjects, workspaceTabs],
  );
  const localProjectId = useOptionalTabStore((state) => {
    const tab = state.tabs.find(
      (item) => item.kind === "workspace" && item.id === state.activeTabId,
    );
    return tab?.kind === "workspace" &&
      resolveWorkspaceKey(tab) === resolveWorkspaceKey({ workspacePath, workspaceIdentity })
      ? tab.localProjectId
      : undefined;
  });
  const currentWorkspaceTab =
    projectMenuTabs.find((workspaceTab) =>
      isWorkspaceMenuTabSelected(workspaceTab, {
        workspacePath,
        workspaceIdentity,
        localProjectId,
      }),
    ) ??
    workspaceTabs.find((workspaceTab) =>
      isWorkspaceMenuTabSelected(workspaceTab, {
        workspacePath,
        workspaceIdentity,
        localProjectId,
      }),
    ) ??
    null;
  const currentLocalProject = localProjects.find((project) =>
    isWorkspaceReferenceForLocalProject(project, {
      workspacePath,
      workspaceIdentity,
      localProjectId: currentWorkspaceTab?.localProjectId,
    }),
  );
  const isConversationWorkspace = currentWorkspaceTab?.workspacePurpose === "conversation";
  const canDetachProject =
    allowConversationWorkspaceSelection &&
    allowConversationWorkspaceDetach &&
    !isConversationWorkspace;
  // 会话已有标签 ×，菜单不再提供重复入口；没有 × 的任务配置仍需显式选择无项目工作区。
  const showConversationWorkspaceItem =
    allowConversationWorkspaceSelection && !allowConversationWorkspaceDetach;
  const showCreateProjectItem = allowOpenWorkspace && Boolean(onCreateLocalProject);
  const homeWorkspacePath = inferWorkspaceHomePath(workspacePath);
  const homeWorkspaceLabel = intl.formatMessage({ id: "chat.empty.home" });
  const isCurrentRemoteWorkspace = hasRemoteWorkspaceIdentity(currentWorkspaceTab ?? {});
  const visibleWorkspaceTabs = useVisibleWorkspaceMenuTabs({
    workspaceTabs: projectMenuTabs,
    getListTitle: (path) => getWorkspaceListTitle(path, homeWorkspaceLabel),
    searchQuery: workspaceSearchQuery,
  });
  const currentWorkspaceTitle = isConversationWorkspace
    ? intl.formatMessage({ id: "chat.empty.selectProject" })
    : (currentLocalProject?.name ?? getWorkspaceTriggerTitle(workspacePath, homeWorkspaceLabel));
  const currentSourceKind = currentWorkspaceTab?.projectSourceKind;
  const currentSourceLabel = currentSourceKind
    ? intl.formatMessage({ id: `project.source.${currentSourceKind}` })
    : null;

  return (
    <DropdownMenu>
      <div
        className={cn(
          "group/workspace-chip relative flex min-w-0 items-center rounded-full hover:bg-surface-hover focus-within:bg-surface-hover",
          containerClassName,
        )}
      >
        {canDetachProject ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="pointer-events-none absolute left-1.5 z-10 rounded-full text-foreground-subtle opacity-0 transition-opacity group-hover/workspace-chip:pointer-events-auto group-hover/workspace-chip:opacity-100 group-focus-within/workspace-chip:pointer-events-auto group-focus-within/workspace-chip:opacity-100"
            aria-label={intl.formatMessage({ id: "chat.empty.detachProject" })}
            data-testid={TID_COMPOSER_PROJECT_DETACH}
            onClick={(event) => {
              event.stopPropagation();
              void runUserActionAsync({
                input: {
                  featureId: "workspace.project_binding",
                  action: "detach",
                  trigger: "button",
                },
                operation: () => Promise.resolve(onSelectConversationWorkspace()),
                completed: { resultSource: "optimistic_projection" },
                failureStage: "project_detach",
              });
            }}
          >
            <X className="size-3.5" />
          </Button>
        ) : null}
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="default"
            className={cn(
              "min-w-0 rounded-full bg-transparent text-ui-base/relaxed hover:bg-transparent",
              "max-w-[15rem] pl-3 pr-2",
              triggerClassName,
            )}
            aria-label={intl.formatMessage({ id: "chat.empty.workspaceMenu" })}
            data-testid={TID_COMPOSER_WORKSPACE_TRIGGER}
            title={
              currentSourceLabel
                ? `${currentWorkspaceTitle} · ${currentSourceLabel}`
                : currentWorkspaceTitle
            }
          >
            <ProjectSourceIcon
              kind={currentSourceKind ?? (isCurrentRemoteWorkspace ? "remote" : "local")}
              localIcon={homeWorkspacePath === workspacePath ? House : Folder}
              className={cn(
                "transition-opacity",
                // 关闭按钮和项目图标占用同一位置。只有允许脱离项目时才隐藏底层图标，
                // 否则 X 会直接叠在图标上；定时任务禁用该能力时则让项目图标保持可见。
                canDetachProject &&
                  "group-hover/workspace-chip:opacity-0 group-focus-within/workspace-chip:opacity-0",
              )}
            />
            <span className="block max-w-full truncate">{currentWorkspaceTitle}</span>
            {triggerIndicator ?? <ChevronDownIcon className="size-3.5 text-foreground-subtle" />}
          </Button>
        </DropdownMenuTrigger>
      </div>
      <DropdownMenuContent align="start" side="top" className="w-72 p-0">
        <div
          data-slot="command-input-wrapper"
          className="p-1 border-b border-border"
          onKeyDown={(event) => event.stopPropagation()}
        >
          <InputGroup className="min-h-8 border-0 !bg-transparent hover:border-input-border-hover ">
            <InputGroupInput
              data-slot="command-input"
              value={workspaceSearchQuery}
              placeholder={intl.formatMessage({
                id: "chat.empty.workspaceSearchPlaceholder",
              })}
              onChange={(event) => setWorkspaceSearchQuery(event.target.value)}
              className="w-full px-0 text-ui-base/relaxed text-foreground placeholder:text-foreground-subtlest"
            />
            <InputGroupAddon>
              <SearchIcon className="size-4 shrink-0 text-foreground-subtlest" />
            </InputGroupAddon>
          </InputGroup>
        </div>
        <div className="p-1">
          {visibleWorkspaceTabs.map((workspaceTab, index) => {
            const workspaceTitle = workspaceTab.localProjectId
              ? workspaceTab.label
              : getWorkspaceListTitle(workspaceTab.workspacePath, homeWorkspaceLabel);
            const isRemoteWorkspace = hasRemoteWorkspaceIdentity(workspaceTab);

            return (
              <DropdownMenuCheckboxItem
                key={`${workspaceTab.workspaceIdentity ?? workspaceTab.remoteSessionId ?? "local"}:${workspaceTab.workspacePath}:${index}`}
                checked={isWorkspaceMenuTabSelected(workspaceTab, {
                  workspacePath,
                  workspaceIdentity,
                  localProjectId,
                })}
                onSelect={() => {
                  void runUserActionAsync({
                    input: {
                      featureId: isConversationWorkspace
                        ? "workspace.project_binding"
                        : "workspace.local.lifecycle",
                      action: isConversationWorkspace ? "attach" : "switch",
                      trigger: "menu",
                      workspaceKind: isRemoteWorkspace ? "remote" : "local",
                    },
                    operation: async () => {
                      // 中文依据：再次选中旧 tab 只切换草稿，必须先清除 owner 的隐藏事实才会恢复侧栏。
                      await navigateProject(workspaceTab, "show");
                      onSelectWorkspace(workspaceTab);
                    },
                    completed: { resultSource: "local_commit" },
                    failureStage: "workspace_switch",
                  }).catch((error) => {
                    logger.error("[ChatEmptyWorkspacePreviewMenu] 恢复侧栏项目失败", { error });
                    toast(sidebarText("projectActionFailed"), { variant: "warning" });
                  });
                }}
              >
                <ProjectSourceIcon
                  kind={workspaceTab.projectSourceKind ?? (isRemoteWorkspace ? "remote" : "local")}
                  localIcon={
                    inferWorkspaceHomePath(workspaceTab.workspacePath) ===
                    workspaceTab.workspacePath
                      ? House
                      : Folder
                  }
                />
                <span className="min-w-0 flex-1 truncate">{workspaceTitle}</span>
              </DropdownMenuCheckboxItem>
            );
          })}
          {visibleWorkspaceTabs.length === 0 ? (
            <div className="px-2 py-2 text-ui-base text-foreground-subtlest">
              {intl.formatMessage({ id: "chat.empty.workspaceSearchEmpty" })}
            </div>
          ) : null}

          {showCreateProjectItem || showConversationWorkspaceItem ? (
            <DropdownMenuSeparator />
          ) : null}
          {showCreateProjectItem ? (
            <DropdownMenuItem onSelect={() => setCreateProjectDialogOpen(true)}>
              <FolderPlus className="size-4 text-foreground-subtle" />
              <span>{intl.formatMessage({ id: "chat.empty.createProject.menu" })}</span>
            </DropdownMenuItem>
          ) : null}
          {showConversationWorkspaceItem ? (
            <DropdownMenuCheckboxItem
              data-testid={TID_COMPOSER_WORK_OUTSIDE_PROJECT}
              checked={isConversationWorkspace}
              onSelect={() =>
                void runUserActionAsync({
                  input: {
                    featureId: "workspace.project_binding",
                    action: "work_outside_project",
                    trigger: "menu",
                  },
                  operation: () => Promise.resolve(onSelectConversationWorkspace()),
                  completed: { resultSource: "optimistic_projection" },
                  failureStage: "project_detach",
                })
              }
            >
              <MessageCircle className="size-4 text-foreground-subtle" />
              <span>{intl.formatMessage({ id: "chat.empty.workOutsideProject" })}</span>
            </DropdownMenuCheckboxItem>
          ) : null}
        </div>
      </DropdownMenuContent>
      {onCreateLocalProject ? (
        <ChatEmptyCreateProjectDialog
          open={createProjectDialogOpen}
          onOpenChange={setCreateProjectDialogOpen}
          onCreate={onCreateLocalProject}
        />
      ) : null}
    </DropdownMenu>
  );
}
