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
  Link2Off,
  LoaderCircle,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Settings2,
  Trash2,
} from "lucide-react";
import type { LCodeTaskMeta } from "@lcode/shared";
import { replaceRemoteWorkspaceIdentityPath } from "@lcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { canDetachMissingWorkspace } from "@/features/worktree/model/worktreeSidebar.js";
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
  hasChats,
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
  hasChats?: boolean;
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
  const [resuming, setResuming] = useState(false);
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
    resuming ||
    ["preparing", "archiving", "restoring", "updating", "deleting"].includes(binding.status)
      ? LoaderCircle
      : binding.status === "ready"
        ? CircleCheck
        : binding.status === "archived"
          ? Archive
          : CircleAlert;
  const target = {
    ...projectOwner,
    ...(binding.projectId ? { localProjectId: binding.projectId } : {}),
    bindingId: binding.id,
  };
  const showDisclosure = hasChats ?? Boolean(onToggle);
  const create = () => {
    if (!ready) return;
    onCreateTask?.(worktreeDraftRequest(entry));
  };
  const resumeWorktree = async () => {
    if (resuming || !available || readOnly || !resolved.rpcReady) return;
    if (typeof resolved.services.worktreeService?.resumePreparation !== "function") {
      openSettings(target);
      return;
    }
    setResuming(true);
    try {
      await resolved.services.worktreeService.resumePreparation({
        workspacePath: origin.workspacePath,
        ...(origin.workspaceIdentity ? { workspaceIdentity: origin.workspaceIdentity } : {}),
        bindingId: binding.id,
      });
      useWorktreeLifecycleStore
        .getState()
        .invalidate(origin.workspacePath, origin.workspaceIdentity);
    } catch {
      useWorktreeLifecycleStore
        .getState()
        .invalidate(origin.workspacePath, origin.workspaceIdentity);
      toast(sidebarText("resumeWorktreeFailed"));
    } finally {
      setResuming(false);
    }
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
  const canResume =
    !binding.external &&
    binding.ownerRef?.kind !== "executionSet" &&
    ["cancelled", "failed"].includes(binding.status);
  const detach = canDetachMissingWorkspace(binding);
  const items = [
    {
      id: "worktree.newTask",
      label: text("worktree.newTask"),
      icon: Plus,
      disabled: !ready || !onCreateTask,
      title: ready ? undefined : available ? status : sidebarText("offline"),
      action: create,
    },
    {
      id: "worktree.resumePreparation",
      label: sidebarText("resumeWorktreePreparation"),
      icon: RotateCcw,
      hidden: !canResume,
      disabled: !available || readOnly || !resolved.rpcReady || resuming,
      action: () => void resumeWorktree(),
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
    {
      id: detach ? "worktree.detach" : "worktree.discard",
      icon: detach ? Link2Off : Trash2,
      hidden: binding.external && !detach,
      disabled:
        !available ||
        readOnly ||
        (detach && !resolved.rpcReady) ||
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
              aria-expanded={showDisclosure && onToggle ? !collapsed : undefined}
              aria-label={label}
              onClick={showDisclosure ? onToggle : ready ? create : undefined}
            >
              {showDisclosure && onToggle ? (
                <ChevronRight
                  className={`size-3.5 shrink-0 transition-transform ${collapsed ? "" : "rotate-90"}`}
                />
              ) : onToggle ? (
                <ChevronRight aria-hidden="true" className="invisible size-3.5 shrink-0" />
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
                {renderMenuBody(DropdownMenuItem, DropdownMenuSeparator)}
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </div>
      </ContextMenuTrigger>
      {/* 右键点击点两侧的可用空间小于视口；复用共享菜单的宽度约束，避免窄屏长文案被裁掉。 */}
      <ContextMenuContent>
        {renderMenuBody(ContextMenuItem, ContextMenuSeparator)}
      </ContextMenuContent>
    </ContextMenu>
  );

  function renderMenuBody(
    MenuItem: typeof DropdownMenuItem | typeof ContextMenuItem,
    MenuSeparator: typeof DropdownMenuSeparator | typeof ContextMenuSeparator,
  ) {
    return (
      <>
        {remote ? (
          <MenuItem disabled>
            {sidebarText("remoteTree")} · {origin.label}
          </MenuItem>
        ) : null}
        {items.slice(0, -1).map((item) => (
          <MenuItem
            key={item.id}
            disabled={item.disabled}
            title={item.title}
            onSelect={item.action}
          >
            <item.icon className="size-3.5" />
            <span className="min-w-0 whitespace-normal">
              {"label" in item && item.label ? item.label : text(item.id)}
            </span>
          </MenuItem>
        ))}
        <SidebarPlacementItems
          entry={entryRef}
          projectOwner={projectOwner}
          Item={MenuItem}
          Separator={MenuSeparator}
        />
        <MenuSeparator />
        <MenuItem onSelect={() => openSettings(target)}>
          <Settings2 className="size-3.5" />
          {text("worktree.manage")}
        </MenuItem>
      </>
    );
  }
}
