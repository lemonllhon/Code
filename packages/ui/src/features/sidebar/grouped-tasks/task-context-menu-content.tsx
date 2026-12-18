import { Trash2 } from "lucide-react";
import type { LCodeTaskMeta } from "@lcode/shared";
import { usePermanentTaskDeletion } from "@/features/sidebar/hooks/usePermanentTaskDeletion.js";
import { useTaskLockAction } from "@/features/sidebar/hooks/useTaskLockAction.js";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import type { TaskDirectoryActions } from "@/features/sidebar/tasks/useTaskListItemContextActions.js";
import { TaskForkMenu } from "@/features/sidebar/tasks/TaskForkMenu.js";
import type { TaskForkNavigation } from "@/features/sidebar/hooks/useTaskFork.js";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu.js";
import { TaskGroupColorDot } from "./colors.js";
import type { TaskGroupMenuItem } from "./types.js";

export function GroupedTaskContextMenuContent({
  task,
  currentGroupId,
  groups,
  intl,
  fileManagerLabel,
  directory,
  taskSessionFile,
  taskNativeSessionLogFile,
  onMoveTaskToGroup,
  onMoveTaskToTop,
  onStartRenameTask,
  onArchiveTask,
  onMarkTaskAsUnread,
  onOpenTaskPathInFileManager,
  onCopyText,
  onOpenTaskFeedback,
  disabledReason,
  remoteSessionId,
  onForkCreated,
}: {
  task: LCodeTaskMeta;
  currentGroupId?: string;
  groups: TaskGroupMenuItem[];
  intl: {
    formatMessage: (desc: { id: string }) => string;
  };
  fileManagerLabel: string;
  directory: TaskDirectoryActions;
  taskSessionFile: { loading: boolean; path: string | null; exists: boolean };
  taskNativeSessionLogFile: { loading: boolean; path: string | null };
  onMoveTaskToGroup: (task: LCodeTaskMeta, groupId: string | null) => void;
  onMoveTaskToTop: (task: LCodeTaskMeta) => void;
  onStartRenameTask: (task: LCodeTaskMeta) => void;
  onArchiveTask: (task: LCodeTaskMeta) => void;
  onMarkTaskAsUnread: (task: LCodeTaskMeta) => void;
  onOpenTaskPathInFileManager: () => void;
  onCopyText: (label: string, text: string | null) => void;
  onOpenTaskFeedback: () => void;
  disabledReason?: string;
  remoteSessionId?: string;
  onForkCreated: TaskForkNavigation;
}) {
  const toggleTaskLock = useTaskLockAction(task, remoteSessionId);
  const handleDeleteTask = usePermanentTaskDeletion({ task, remoteSessionId });
  const sidebarText = useSidebarText();
  return (
    <ContextMenuContent className="w-56">
      <TaskForkMenu
        task={task}
        remoteSessionId={remoteSessionId}
        onCreated={onForkCreated}
        disabled={Boolean(disabledReason)}
      />
      <ContextMenuSub>
        <ContextMenuSubTrigger disabled={Boolean(disabledReason)} title={disabledReason}>
          {intl.formatMessage({ id: "taskGroup.moveToGroup" })}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="w-52">
          <ContextMenuItem
            disabled={Boolean(disabledReason) || !currentGroupId}
            title={disabledReason}
            onSelect={() => {
              if (!disabledReason) {
                onMoveTaskToGroup(task, null);
              }
            }}
          >
            {intl.formatMessage({ id: "taskGroup.removeFromGroup" })}
          </ContextMenuItem>
          <ContextMenuSeparator />
          {groups.map((group) => (
            <ContextMenuItem
              key={group.id}
              disabled={Boolean(disabledReason) || group.id === currentGroupId}
              title={disabledReason}
              onSelect={() => {
                if (!disabledReason) {
                  onMoveTaskToGroup(task, group.id);
                }
              }}
            >
              <TaskGroupColorDot color={group.color} />
              <span className="truncate">{group.title}</span>
            </ContextMenuItem>
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuItem
        disabled={Boolean(disabledReason)}
        title={disabledReason}
        onSelect={toggleTaskLock}
      >
        {intl.formatMessage({ id: task.locked ? "taskList.unlock" : "taskList.lock" })}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={Boolean(disabledReason)}
        title={disabledReason}
        onSelect={() => {
          if (!disabledReason) {
            onMoveTaskToTop(task);
          }
        }}
      >
        {intl.formatMessage({ id: "taskGroup.moveToTop" })}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={Boolean(disabledReason)}
        title={disabledReason}
        onSelect={() => {
          if (!disabledReason) {
            onStartRenameTask(task);
          }
        }}
      >
        {intl.formatMessage({ id: "taskList.rename" })}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={Boolean(disabledReason)}
        title={disabledReason}
        onSelect={() => {
          if (!disabledReason) {
            onMarkTaskAsUnread(task);
          }
        }}
      >
        {intl.formatMessage({ id: "taskList.markAsUnread" })}
      </ContextMenuItem>
      {!task.locked ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            disabled={Boolean(disabledReason)}
            title={disabledReason}
            onSelect={() => {
              if (!disabledReason) onArchiveTask(task);
            }}
          >
            {intl.formatMessage({ id: "taskList.archive" })}
          </ContextMenuItem>
          <ContextMenuItem
            variant="destructive"
            data-testid="task-delete-permanently"
            disabled={Boolean(disabledReason)}
            title={disabledReason}
            onSelect={() => {
              if (!disabledReason) void handleDeleteTask();
            }}
          >
            <Trash2 aria-hidden="true" className="size-3.5" />
            {sidebarText("deleteTaskPermanently")}
          </ContextMenuItem>
        </>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={Boolean(disabledReason) || !directory.canOpen}
        title={disabledReason ?? directory.disabledReason ?? directory.openDisabledReason}
        onSelect={() => {
          if (!disabledReason && directory.canOpen) {
            onOpenTaskPathInFileManager();
          }
        }}
      >
        {fileManagerLabel}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={Boolean(disabledReason) || !directory.path}
        title={disabledReason ?? directory.disabledReason}
        onSelect={() => onCopyText(directory.copyLabel, directory.path)}
      >
        {directory.copyLabel}
      </ContextMenuItem>
      {taskSessionFile.exists ? (
        <ContextMenuItem
          disabled={taskSessionFile.loading || !taskSessionFile.path}
          onSelect={() =>
            onCopyText(intl.formatMessage({ id: "appHeader.copyTaskPath" }), taskSessionFile.path)
          }
        >
          {intl.formatMessage({ id: "appHeader.copyTaskPath" })}
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem
        disabled={taskNativeSessionLogFile.loading || !taskNativeSessionLogFile.path}
        onSelect={() =>
          onCopyText(
            intl.formatMessage({ id: "appHeader.copyLogPath" }),
            taskNativeSessionLogFile.path,
          )
        }
      >
        {intl.formatMessage({ id: "appHeader.copyLogPath" })}
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() =>
          onCopyText(intl.formatMessage({ id: "appHeader.copySessionId" }), task.taskId)
        }
      >
        {intl.formatMessage({ id: "appHeader.copySessionId" })}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={onOpenTaskFeedback}>
        {intl.formatMessage({ id: "taskList.feedback" })}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
