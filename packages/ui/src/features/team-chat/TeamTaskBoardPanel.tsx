import { useState } from "react";
import { CheckCircle2, Plus } from "lucide-react";
import type { TeamMember, TeamRoom, TeamRoomMutation, TeamTask } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

export function TeamTaskBoardPanel({
  room,
  members,
  tasks,
  onMutate,
}: {
  room: TeamRoom;
  members: readonly TeamMember[];
  tasks: readonly TeamTask[];
  onMutate: (mutation: TeamRoomMutation) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [taskTitle, setTaskTitle] = useState("");

  const handleAddTask = async () => {
    const trimmed = taskTitle.trim();
    const ownerMemberId = room.adminMemberId ?? members[0]?.memberId;
    if (!trimmed || !ownerMemberId) return;
    setTaskTitle("");
    await onMutate({
      kind: "upsertTask",
      roomId: room.roomId,
      ownerMemberId,
      title: trimmed,
      status: "active",
    });
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex gap-1.5">
        <Input
          data-testid="team-add-task-input"
          value={taskTitle}
          onChange={(e) => setTaskTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleAddTask();
            }
          }}
          placeholder={t("teamChat.room.addTaskPlaceholder")}
          className="h-8 text-ui-xs"
        />
        <Button
          size="sm"
          data-testid="team-add-task-btn"
          onClick={() => void handleAddTask()}
          className="h-8 shrink-0 px-2.5"
        >
          <Plus className="size-3.5" />
        </Button>
      </div>
      {tasks.length === 0 ? (
        <p className="py-4 text-center text-ui-xs text-foreground-muted">
          {t("teamChat.room.emptyTasks")}
        </p>
      ) : (
        tasks.map((task) => {
          const owner = members.find((m) => m.memberId === task.ownerMemberId);
          return (
            <div
              key={task.taskId}
              className="rounded-lg border border-border bg-background p-2.5 text-ui-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="font-medium text-foreground">{task.title}</span>
                <button
                  type="button"
                  onClick={() =>
                    void onMutate({
                      kind: "upsertTask",
                      roomId: room.roomId,
                      taskId: task.taskId,
                      ownerMemberId: task.ownerMemberId,
                      title: task.title,
                      status: task.status === "done" ? "active" : "done",
                    })
                  }
                  className={cn(
                    "shrink-0 rounded px-1.5 py-0.5 text-ui-xs",
                    task.status === "done"
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : task.status === "blocked"
                        ? "bg-amber-500/20 text-amber-800 dark:text-amber-300"
                        : "bg-surface-subtle text-foreground-muted",
                  )}
                >
                  <CheckCircle2 className="mr-0.5 inline size-3" />
                  {task.status}
                </button>
              </div>
              {owner ? <div className="mt-1 text-foreground-muted">{owner.displayName}</div> : null}
            </div>
          );
        })
      )}
    </div>
  );
}
