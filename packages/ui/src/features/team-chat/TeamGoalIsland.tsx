import { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  FolderGit2,
  GitBranch,
  Globe,
  Pause,
  Play,
  Square,
  Target,
} from "lucide-react";
import type { TeamGoal, TeamRoom, TeamRoomControlInput, TeamRoomMutation } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

export interface TeamGoalIslandProps {
  room: TeamRoom;
  goal: TeamGoal | null;
  onMutate: (mutation: TeamRoomMutation) => Promise<void>;
  onControl: (control: TeamRoomControlInput) => Promise<void>;
}

export function TeamGoalIsland({ room, goal, onMutate, onControl }: TeamGoalIslandProps) {
  const { intl } = useLCodeIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const [expanded, setExpanded] = useState(false);
  const [creatingGoal, setCreatingGoal] = useState(false);
  const [goalTitle, setGoalTitle] = useState("");
  const [stagesText, setStagesText] = useState("");

  const handleSaveGoal = async () => {
    const title = goalTitle.trim();
    if (!title) return;
    const rawStages = stagesText
      .split(/\r?\n/u)
      .map((s) => s.trim())
      .filter(Boolean);
    const stages = (rawStages.length > 0 ? rawStages : [title]).map((stageTitle, index) => ({
      id: `stg_${index + 1}`,
      title: stageTitle,
      acceptance: stageTitle,
      status: index === 0 ? ("active" as const) : ("pending" as const),
      tasks: [],
    }));
    const now = Date.now();
    await onMutate({
      kind: "updateGoal",
      roomId: room.roomId,
      goal: {
        id: `goal_${now.toString(36)}`,
        title,
        objective: title,
        acceptance: "",
        constraints: [],
        status: "active",
        currentStageIndex: 0,
        stages,
        updatedAt: now,
      },
    });
    setGoalTitle("");
    setStagesText("");
    setCreatingGoal(false);
    setExpanded(true);
  };

  const activeStageIndex = goal
    ? Math.max(
        0,
        goal.stages.findIndex((s) => s.status === "active"),
      )
    : 0;
  const doneCount = goal ? goal.stages.filter((s) => s.status === "passed").length : 0;

  return (
    <div
      data-testid="team-goal-island"
      className="border-b border-border bg-surface-subtle/60 px-3 py-2 md:px-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {room.project ? (
            <span
              data-testid="team-room-project-badge"
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 text-ui-xs font-medium text-foreground"
            >
              {room.project.isolation === "worktree" ? (
                <GitBranch className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <FolderGit2 className="size-3 shrink-0" />
              )}
              <span className="truncate">{room.project.projectLabel}</span>
              {room.project.isolation === "worktree" ? (
                <span className="text-foreground-muted">· {t("teamChat.nav.worktreeTag")}</span>
              ) : null}
              {room.partIndex > 1 ? (
                <span className="text-foreground-subtlest">
                  · {t("teamChat.room.partIndexTag", { part: room.partIndex })}
                </span>
              ) : null}
            </span>
          ) : (
            <span
              data-testid="team-room-project-badge"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 text-ui-xs text-foreground-muted"
            >
              <Globe className="size-3" />
              {t("teamChat.nav.freeGroupTag")}
            </span>
          )}

          {goal ? (
            <button
              type="button"
              data-testid="team-goal-capsule"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-ui-xs font-medium text-foreground hover:bg-primary/15"
            >
              <Target className="size-3.5 shrink-0 text-primary" />
              <span className="truncate max-w-[200px] sm:max-w-[320px]">{goal.title}</span>
              <span className="shrink-0 text-foreground-muted">
                {t("teamChat.room.goalPhaseProgress", {
                  current: Math.min(
                    goal.stages.length,
                    doneCount + (goal.status === "complete" ? 0 : 1),
                  ),
                  total: goal.stages.length,
                })}
              </span>
              {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </button>
          ) : (
            <button
              type="button"
              data-testid="team-goal-set-open"
              onClick={() => setCreatingGoal((v) => !v)}
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2.5 py-0.5 text-ui-xs text-foreground-muted hover:bg-surface-hover hover:text-foreground"
            >
              <Target className="size-3" />
              {t("teamChat.room.goalSetBtn")}
            </button>
          )}
        </div>

        {goal && (goal.status === "active" || goal.status === "paused") ? (
          <div className="flex items-center gap-1">
            {goal.status === "active" ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void onControl({ action: "pauseGoal", roomId: room.roomId })}
                className="h-7 gap-1 px-2 text-ui-xs"
              >
                <Pause className="size-3" />
                {t("teamChat.room.goalPause")}
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void onControl({ action: "resumeGoal", roomId: room.roomId })}
                className="h-7 gap-1 px-2 text-ui-xs"
              >
                <Play className="size-3" />
                {t("teamChat.room.goalResume")}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void onControl({ action: "stopGoal", roomId: room.roomId })}
              className="h-7 gap-1 px-2 text-ui-xs text-destructive hover:text-destructive"
            >
              <Square className="size-3" />
              {t("teamChat.room.goalStop")}
            </Button>
          </div>
        ) : null}
      </div>

      {creatingGoal ? (
        <div
          data-testid="team-goal-editor"
          className="mt-2 flex flex-col gap-2 rounded-lg border border-border bg-background p-3"
        >
          <Input
            data-testid="team-goal-title-input"
            value={goalTitle}
            onChange={(e) => setGoalTitle(e.target.value)}
            placeholder={t("teamChat.room.goalTitlePlaceholder")}
            className="text-ui-sm"
          />
          <textarea
            data-testid="team-goal-stages-input"
            value={stagesText}
            onChange={(e) => setStagesText(e.target.value)}
            rows={2}
            placeholder={t("teamChat.room.goalStagePlaceholder")}
            className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-ui-sm text-foreground"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setCreatingGoal(false)}>
              {t("teamChat.hub.confirmCancel")}
            </Button>
            <Button
              size="sm"
              data-testid="team-goal-save-btn"
              disabled={!goalTitle.trim()}
              onClick={() => void handleSaveGoal()}
            >
              {t("teamChat.room.goalSave")}
            </Button>
          </div>
        </div>
      ) : null}

      {expanded && goal ? (
        <div
          data-testid="team-goal-drawer"
          className="mt-2 flex flex-col gap-1.5 rounded-lg border border-border bg-background p-3"
        >
          {goal.stages.map((stage, idx) => (
            <div
              key={stage.id}
              className={cn(
                "flex items-start gap-2 rounded-md px-2 py-1.5 text-ui-xs",
                idx === activeStageIndex && stage.status === "active" && "bg-primary/10",
              )}
            >
              {stage.status === "passed" ? (
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Circle className="mt-0.5 size-3.5 shrink-0 text-foreground-subtlest" />
              )}
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground">
                  {idx + 1}. {stage.title}
                </div>
                {stage.evidence ? (
                  <div className="mt-0.5 text-foreground-muted">{stage.evidence}</div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
