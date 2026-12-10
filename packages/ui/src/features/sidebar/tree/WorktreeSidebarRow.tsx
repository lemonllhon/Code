import { useState } from "react";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { SidebarSourceReadError } from "./SidebarSourceReadError.js";
import { SidebarPlacementItems } from "./SidebarPlacementItems.js";
import { treeProjectOwner, treeRef } from "./sidebarReferences.js";
import { worktreeDraftRequest } from "./sidebarDraftRequests.js";
import { useSidebarText } from "./sidebarText.js";
import {
  Archive,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Copy,
  FolderOpen,
  GitBranch,
  GitFork,
  LoaderCircle,
  MoreHorizontal,
  Plus,
  Settings2,
  Trash2,
} from "lucide-react";
import type { LCodeTaskMeta } from "@lcode/shared";
import { replaceRemoteWorkspaceIdentityPath } from "@lcode/shared";
import type { SidebarWorktreeEntry } from "@/features/sidebar/hooks/useSidebarWorktrees.js";
import { useTaskFork } from "@/features/sidebar/hooks/useTaskFork.js";
import { useTaskForkAvailability } from "@/features/sidebar/hooks/useTaskForkAvailability.js";
import { useFileContextActions } from "@/features/file-explorer/hooks/useFileContextActions.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useOpenWorktreeSettings } from "@/features/settings/worktree-git/hooks/useOpenWorktreeSettings.js";
import { Button } from "@/components/ui/button.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import type { CreateTaskRequest } from "@/features/app-shell/layout/types.js";
import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { isWorkspaceReadOnly } from "@/features/app-shell/store/tabStore.js";

export interface WorktreeFileTarget {
  workspacePath: string;
  workspaceName: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
}
export function WorktreeSidebarRow({
  entry,
  task,
  collapsed,
  onToggle,
  available,
  onCreateTask,
  onOpenFileTree,
  onSelectTask,
  sourceReadError,
  sourceRefreshing,
  onRefreshSource,
}: {
  entry: SidebarWorktreeEntry;
  task?: LCodeTaskMeta;
  collapsed: boolean;
  onToggle?: () => void;
  available: boolean;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onOpenFileTree?: (target: WorktreeFileTarget) => void;
  onSelectTask: (path: string, taskId: string, identity?: string) => void;
  sourceReadError?: string;
  sourceRefreshing?: boolean;
  onRefreshSource?: () => void;
}) {
  const { intl } = useLCodeIntl();
  const { binding, origin } = entry;
  const sidebarText = useSidebarText();
  const remote = Boolean(origin.workspaceIdentity || origin.remoteSessionId || origin.remoteTarget);
  const entryRef = treeRef(entry);
  const projectOwner = treeProjectOwner(entry);
  const openSettings = useOpenWorktreeSettings();
  const { copyAbsolutePath } = useFileContextActions();
  const [contextOpen, setContextOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const text = (id: string) => intl.formatMessage({ id });
  const forkTask = task ?? {
    taskId: binding.taskId,
    workspacePath: origin.workspacePath,
    workspaceIdentity: origin.workspaceIdentity,
    executionBindingId: binding.id,
  };
  const { fork, pending, resolved } = useTaskFork(forkTask, origin.remoteSessionId, onSelectTask);
  const readOnly = useOptionalTabStore((state) =>
    isWorkspaceReadOnly(state, origin.workspacePath, origin.workspaceIdentity),
  );
  const ready = available && !readOnly && resolved.rpcReady && binding.status === "ready";
  const availability = useTaskForkAvailability(
    forkTask,
    resolved,
    available && !readOnly && (contextOpen || moreOpen),
  );
  const sourceHint = task
    ? intl.formatMessage(
        { id: "worktree.forkSource" },
        { title: task.title || text("taskList.untitled") },
      )
    : text("worktree.forkSourceUnavailable");
  const label = binding.displayName ?? binding.branch;
  const status = text(`worktree.binding.${binding.status}`);
  const Status =
    binding.status === "ready"
      ? CircleCheck
      : binding.status === "archived"
        ? Archive
        : ["preparing", "archiving", "restoring", "updating", "deleting"].includes(binding.status)
          ? LoaderCircle
          : CircleAlert;
  const target = {
    ...projectOwner,
    bindingId: binding.id,
  };
  const create = () => {
    if (!ready) return;
    onCreateTask?.(worktreeDraftRequest(entry));
  };
  const openFolder = () =>
    onOpenFileTree?.({
      workspacePath: binding.checkoutPath,
      workspaceIdentity: binding.workspaceIdentity
        ? (replaceRemoteWorkspaceIdentityPath(binding.workspaceIdentity, binding.checkoutPath) ??
          binding.workspaceIdentity)
        : undefined,
      workspaceRemoteSessionId: origin.remoteSessionId,
      workspaceName: label,
    });
  const items = [
    {
      id: "worktree.newTask",
      icon: Plus,
      disabled: !ready || !onCreateTask,
      title: ready ? undefined : available ? status : sidebarText("offline"),
      action: create,
    },
    {
      id: "taskList.fork.sameWorktree",
      icon: GitFork,
      disabled: !ready || !task || pending || !availability.same,
      title: sourceHint,
      action: () => void fork("same"),
    },
    {
      id: "taskList.fork.newWorktree",
      icon: GitBranch,
      hidden: !ready || !task || !availability.worktree,
      disabled: pending,
      title: sourceHint,
      action: () => void fork("worktree"),
    },
    {
      id: "worktree.openFolder",
      icon: FolderOpen,
      disabled: !ready || !onOpenFileTree,
      action: openFolder,
    },
    {
      id: "worktree.copyPath",
      icon: Copy,
      disabled: !binding.checkoutPath,
      action: () => void copyAbsolutePath({ path: binding.checkoutPath, kind: "directory" }),
    },
    {
      id: "worktree.flex.create",
      icon: Plus,
      // 新建依赖 Host 的仓库能力，删除与管理已有绑定仍由各自的生命周期门禁决定。
      hidden: !availability.canCreate,
      action: () =>
        openSettings({ ...target, bindingId: undefined, sessionId: undefined, action: "create" }),
    },
    // 目录缺失不代表绑定失效；删除入口按 Host 可用性开放，由既有 discard owner 核验并清理分支与会话。
    {
      id: "worktree.discard",
      icon: Trash2,
      disabled:
        !available ||
        readOnly ||
        binding.external === true ||
        binding.ownerRef?.kind === "executionSet",
      action: () => openSettings({ ...target, action: "delete" }),
    },
    { id: "worktree.manage", icon: Settings2, disabled: false, action: () => openSettings(target) },
  ].filter((item) => !item.hidden);
  return (
    <ContextMenu onOpenChange={setContextOpen}>
      <ContextMenuTrigger asChild>
        <div
          className="group flex h-8 min-w-0 items-center gap-0.5 rounded-md px-1 hover:bg-surface-hover"
          data-testid="sidebar-worktree"
          data-binding-id={binding.id}
          onContextMenu={(event) => event.stopPropagation()}
        >
          <ControlHintTooltip
            title={`${origin.label} · ${binding.branch} · ${status}`}
            side="right"
            triggerClassName="shrink"
            standalone
          >
            <button
              type="button"
              className="-mx-1 flex min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1 text-left text-ui-base hover:text-foreground focus-visible:ring-2 focus-visible:ring-input-border-focused"
              aria-expanded={onToggle ? !collapsed : undefined}
              aria-label={label}
              onClick={onToggle}
            >
              {onToggle ? (
                <ChevronRight
                  className={`size-3.5 shrink-0 transition-transform ${collapsed ? "" : "rotate-90"}`}
                />
              ) : null}
              <GitBranch className="size-3.5 shrink-0 text-foreground-subtle" />
              <span className="min-w-0 truncate">{label}</span>
            </button>
          </ControlHintTooltip>
          {sourceReadError ? (
            <SidebarSourceReadError
              label={label}
              workspacePath={origin.workspacePath}
              error={sourceReadError}
              refreshing={sourceRefreshing}
              onRefresh={onRefreshSource}
            />
          ) : null}
          <span className="max-w-20 truncate text-ui-xs text-foreground-subtlest">
            {sidebarText(remote ? "remoteTree" : "localTree")} · {origin.label}
          </span>
          <span
            role="img"
            aria-label={status}
            className="flex shrink-0 px-1 text-foreground-subtle"
          >
            <Status
              className={`size-3 ${Status === LoaderCircle ? "animate-spin motion-reduce:animate-none" : ""}`}
            />
          </span>
          <span
            className={`flex shrink-0 items-center ${contextOpen || moreOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"}`}
          >
            <ControlHintTooltip title={binding.checkoutPath} standalone>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6 shrink-0"
                aria-label={text("worktree.openFolder")}
                disabled={!ready || !onOpenFileTree}
                onClick={openFolder}
              >
                <FolderOpen className="size-3.5" />
              </Button>
            </ControlHintTooltip>
            <ControlHintTooltip title={text("worktree.newTask")} standalone>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6 shrink-0"
                aria-label={text("worktree.newTask")}
                disabled={!ready || !onCreateTask}
                onClick={create}
              >
                <Plus className="size-3.5" />
              </Button>
            </ControlHintTooltip>
            <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 shrink-0"
                  aria-label={text("worktree.moreActions")}
                >
                  <MoreHorizontal className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {remote ? (
                  <DropdownMenuItem disabled>
                    {sidebarText("remoteTree")} · {origin.label}
                  </DropdownMenuItem>
                ) : null}
                {items.slice(0, -1).map((item) => (
                  <DropdownMenuItem
                    key={item.id}
                    disabled={item.disabled}
                    title={item.title}
                    onSelect={item.action}
                  >
                    <item.icon className="size-3.5" />
                    <span className="min-w-0 whitespace-normal">{text(item.id)}</span>
                  </DropdownMenuItem>
                ))}
                <SidebarPlacementItems
                  entry={entryRef}
                  projectOwner={projectOwner}
                  Item={DropdownMenuItem}
                  Separator={DropdownMenuSeparator}
                />
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => openSettings(target)}>
                  <Settings2 className="size-3.5" />
                  {text("worktree.manage")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </div>
      </ContextMenuTrigger>
      {/* 右键点击点两侧的可用空间小于视口；复用共享菜单的宽度约束，避免窄屏长文案被裁掉。 */}
      <ContextMenuContent>
        {remote ? (
          <ContextMenuItem disabled>
            {sidebarText("remoteTree")} · {origin.label}
          </ContextMenuItem>
        ) : null}
        {items.slice(0, -1).map((item) => (
          <ContextMenuItem
            key={item.id}
            disabled={item.disabled}
            title={item.title}
            onSelect={item.action}
          >
            <item.icon className="size-3.5" />
            <span className="min-w-0 whitespace-normal">{text(item.id)}</span>
          </ContextMenuItem>
        ))}
        <SidebarPlacementItems
          entry={entryRef}
          projectOwner={projectOwner}
          Item={ContextMenuItem}
          Separator={ContextMenuSeparator}
        />
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => openSettings(target)}>
          <Settings2 className="size-3.5" />
          {text("worktree.manage")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
