import { Lock, LockOpen, Pin } from "lucide-react";
import type { LCodeTaskMeta } from "@lcode/shared";
import { TaskRowActionButton } from "@/features/sidebar/grouped-tasks/task-row-action-button.js";
import { useTaskLockAction } from "@/features/sidebar/hooks/useTaskLockAction.js";
import type { deriveTaskLeadingIndicator } from "@/features/sidebar/model/taskListItemPresentation.js";
import { cn } from "@/shared/lib/utils.js";
import { SidebarRunningIndicator } from "./SidebarRunningIndicator.js";

const leadingButtonClass = "size-5 p-0 text-foreground-subtle hover:text-foreground";

function TaskLockButton({
  task,
  remoteSessionId,
  disabledReason,
  label,
}: {
  task: LCodeTaskMeta;
  remoteSessionId?: string;
  disabledReason?: string;
  label: string;
}) {
  const toggleLock = useTaskLockAction(task, remoteSessionId);
  const Icon = task.locked ? Lock : LockOpen;
  return (
    <TaskRowActionButton
      label={label}
      className={leadingButtonClass}
      disabledReason={disabledReason}
      showTooltip
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void toggleLock();
      }}
    >
      <Icon className="size-3.5" />
    </TaskRowActionButton>
  );
}

export function TaskListItemLeadingActions({
  task,
  remoteSessionId,
  isPinned,
  isMobileActive,
  showPinAction,
  actionsVisible,
  indicator,
  timeline,
  hasWorkflowRunLines,
  disabledReason,
  onTogglePinTask,
  intl,
}: {
  task: LCodeTaskMeta;
  remoteSessionId?: string;
  isPinned: boolean;
  isMobileActive: boolean;
  showPinAction: boolean;
  actionsVisible: boolean;
  indicator: ReturnType<typeof deriveTaskLeadingIndicator>;
  timeline: boolean;
  hasWorkflowRunLines: boolean;
  disabledReason?: string;
  onTogglePinTask: (taskId: string, pinned: boolean) => void;
  intl: { formatMessage: (desc: { id: string }) => string };
}) {
  const showPin =
    showPinAction && (actionsVisible || (isPinned && indicator === "none" && !isMobileActive));
  const showLock = task.locked || (showPinAction && actionsVisible);
  const mobileMarkerVisible = isMobileActive && !actionsVisible;
  const showIdleSlot = !mobileMarkerVisible && !showPin && (!showLock || timeline);
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1",
        timeline ? "mt-0.5" : hasWorkflowRunLines ? "mt-1" : undefined,
      )}
    >
      {showLock ? (
        <TaskLockButton
          task={task}
          remoteSessionId={remoteSessionId}
          disabledReason={disabledReason}
          label={intl.formatMessage({ id: task.locked ? "taskList.unlock" : "taskList.lock" })}
        />
      ) : null}
      {showPin ? (
        <TaskRowActionButton
          label={intl.formatMessage({ id: isPinned ? "taskList.unpin" : "taskList.pin" })}
          className={leadingButtonClass}
          disabledReason={disabledReason}
          showTooltip
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onTogglePinTask(task.taskId, !isPinned);
          }}
        >
          <Pin className="size-4" />
        </TaskRowActionButton>
      ) : null}
      {/* 锁和置顶是独立操作；有运行、未读或错误状态时，不能让操作按钮占用其槽位。 */}
      {indicator !== "none" || showIdleSlot ? (
        <span aria-hidden="true" className="flex size-4 items-center justify-center">
          {indicator === "error" ? (
            <span data-error-indicator="true" className="h-1.5 w-1.5 rounded-full bg-destructive" />
          ) : indicator === "unread" ? (
            <span
              data-unread-indicator="true"
              className="h-1.5 w-1.5 rounded-full bg-sky-500 dark:bg-sky-400"
            />
          ) : indicator === "loading" ? (
            <SidebarRunningIndicator />
          ) : timeline && !isPinned ? (
            <span data-idle-indicator="true" className="h-1.5 w-1.5 rounded-full bg-border" />
          ) : null}
        </span>
      ) : null}
      {mobileMarkerVisible ? <span aria-hidden="true" className="size-4" /> : null}
    </div>
  );
}
