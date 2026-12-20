import { useState } from "react";
import { BookMarked, FolderGit2, ListTodo, Square, Users, X } from "lucide-react";
import type {
  ParseQuickTeamProjectCandidate,
  TeamMemoryEntry,
  TeamMember,
  TeamRoom,
  TeamRoomControlInput,
  TeamRoomMutation,
  TeamTask,
  TeamWorkspaceIsolation,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { TeamMemoryPanel } from "./TeamMemoryPanel.js";
import { TeamTaskBoardPanel } from "./TeamTaskBoardPanel.js";
import {
  buildProjectBindingFromCandidate,
  decodeModelSelectionKey,
  encodeModelSelectionKey,
  type TeamModelOption,
} from "./teamChatModels.js";

export interface TeamRoomRightPanelProps {
  room: TeamRoom;
  members: readonly TeamMember[];
  tasks: readonly TeamTask[];
  memories: readonly TeamMemoryEntry[];
  projects: readonly ParseQuickTeamProjectCandidate[];
  modelOptions: readonly TeamModelOption[];
  onMutate: (mutation: TeamRoomMutation) => Promise<void>;
  onControl: (control: TeamRoomControlInput) => Promise<void>;
}

const MEMBER_STATUS_I18N: Record<TeamMember["status"], string> = {
  idle: "teamChat.room.memberStatusIdle",
  working: "teamChat.room.memberStatusWorking",
  done: "teamChat.room.memberStatusDone",
  rate_limited: "teamChat.room.memberStatusRateLimited",
  awaiting_approval: "teamChat.room.memberStatusAwaitingApproval",
  paused: "teamChat.room.memberStatusPaused",
  failed: "teamChat.room.memberStatusFailed",
};

export function TeamRoomRightPanel({
  room,
  members,
  tasks,
  memories,
  projects,
  modelOptions,
  onMutate,
  onControl,
}: TeamRoomRightPanelProps) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [tab, setTab] = useState<"members" | "tasks" | "memory">("members");
  const [bindOpen, setBindOpen] = useState(false);
  const [bindKey, setBindKey] = useState(room.project?.workspaceKey ?? "");
  const [bindIsolation, setBindIsolation] = useState<TeamWorkspaceIsolation>(
    room.project?.isolation ?? "shared",
  );
  const [skillDraft, setSkillDraft] = useState<Record<string, string>>({});

  const handleBindProject = async () => {
    const candidate = projects.find((p) => p.workspaceKey === bindKey);
    const project = buildProjectBindingFromCandidate(candidate, bindIsolation);
    await onMutate({ kind: "bindProject", roomId: room.roomId, project });
    setBindOpen(false);
  };

  return (
    <aside
      data-testid="team-room-right-panel"
      className="flex h-full min-h-0 flex-col bg-surface-subtle/40"
    >
      <div className="flex items-center border-b border-border px-2 py-1.5 gap-1">
        {(
          [
            { id: "members", icon: Users, label: t("teamChat.room.tabMembers") },
            {
              id: "tasks",
              icon: ListTodo,
              label: `${t("teamChat.room.tabTasks")} (${tasks.length})`,
            },
            {
              id: "memory",
              icon: BookMarked,
              label: `${t("teamChat.room.tabMemory")} (${memories.length})`,
            },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`team-panel-tab-${item.id}`}
              onClick={() => setTab(item.id)}
              className={cn(
                "flex min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-2 py-1.5 text-ui-xs font-medium transition-colors",
                tab === item.id
                  ? "bg-background text-foreground shadow-sm"
                  : "text-foreground-muted hover:text-foreground",
              )}
            >
              <Icon className="size-3.5 shrink-0" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "members" ? (
          <div className="flex flex-col gap-3">
            <div className="rounded-lg border border-border bg-background p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-ui-xs font-semibold text-foreground">
                  <FolderGit2 className="size-3.5" />
                  {t("teamChat.room.projectBindingTitle")}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="team-bind-project-toggle"
                  onClick={() => setBindOpen((v) => !v)}
                  className="h-6 px-2 text-ui-xs"
                >
                  {t("teamChat.room.bindProjectBtn")}
                </Button>
              </div>
              <div className="mt-1 truncate text-ui-xs text-foreground-muted">
                {room.project
                  ? `${room.project.projectLabel} (${room.project.isolation})`
                  : t("teamChat.nav.freeGroupTag")}
              </div>
              {bindOpen ? (
                <div className="mt-2 flex flex-col gap-2 border-t border-border pt-2">
                  <select
                    data-testid="team-bind-project-select"
                    value={bindKey}
                    onChange={(e) => setBindKey(e.target.value)}
                    className="h-8 rounded border border-border bg-background px-2 text-ui-xs text-foreground"
                  >
                    <option value="">{t("teamChat.builder.projectFreeOption")}</option>
                    {projects.map((p) => (
                      <option key={p.workspaceKey} value={p.workspaceKey}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  {bindKey ? (
                    <select
                      value={bindIsolation}
                      onChange={(e) => setBindIsolation(e.target.value as TeamWorkspaceIsolation)}
                      className="h-8 rounded border border-border bg-background px-2 text-ui-xs text-foreground"
                    >
                      <option value="shared">{t("teamChat.builder.isolationShared")}</option>
                      <option value="worktree">{t("teamChat.builder.isolationWorktree")}</option>
                    </select>
                  ) : null}
                  <Button
                    size="sm"
                    data-testid="team-bind-project-confirm"
                    onClick={() => void handleBindProject()}
                    className="h-7 text-ui-xs"
                  >
                    {t("teamChat.room.bindProjectBtn")}
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-between">
              <span className="text-ui-xs font-semibold text-foreground-muted">
                {t("teamChat.room.tabMembers")} ({members.length})
              </span>
              <Button
                size="sm"
                variant="outline"
                data-testid="team-stop-all-btn"
                onClick={() => void onControl({ action: "stopAll", roomId: room.roomId })}
                className="h-6 gap-1 px-2 text-ui-xs"
              >
                <Square className="size-3" />
                {t("teamChat.room.stopAll")}
              </Button>
            </div>

            {members.map((member) => (
              <div
                key={member.memberId}
                data-testid={`team-member-card-${member.roleName}`}
                className="flex flex-col gap-2 rounded-lg border border-border bg-background p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <TeamMemberAvatar avatar={member.avatar} color={member.color} size="sm" />
                    <div className="min-w-0">
                      <div className="truncate text-ui-sm font-medium text-foreground">
                        {member.displayName}
                      </div>
                      <div className="text-ui-xs text-foreground-muted">
                        {t(MEMBER_STATUS_I18N[member.status])}
                      </div>
                    </div>
                  </div>
                  {member.status === "working" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void onControl({
                          action: "stopMember",
                          roomId: room.roomId,
                          memberId: member.memberId,
                        })
                      }
                      className="h-6 px-2 text-ui-xs text-destructive"
                    >
                      {t("teamChat.room.stopMember")}
                    </Button>
                  ) : null}
                </div>

                <select
                  data-testid={`team-member-model-select-${member.roleName}`}
                  aria-label={`${member.displayName} ${t("teamChat.builder.modelLabel")}`}
                  value={encodeModelSelectionKey(member.modelSelection)}
                  onChange={(e) =>
                    void onMutate({
                      kind: "updateMemberModel",
                      roomId: room.roomId,
                      memberId: member.memberId,
                      modelSelection: decodeModelSelectionKey(e.target.value) ?? null,
                    })
                  }
                  className="h-7 w-full rounded border border-border bg-surface-subtle/50 px-2 text-ui-xs text-foreground"
                >
                  <option value="">{t("teamChat.builder.modelDefault")}</option>
                  {modelOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <div className="flex flex-wrap items-center gap-1">
                  {member.skills.map((skill) => (
                    <span
                      key={skill}
                      className="inline-flex items-center gap-1 rounded-full bg-surface-subtle px-2 py-0.25 text-ui-xs text-foreground"
                    >
                      {skill}
                      <button
                        type="button"
                        onClick={() =>
                          void onMutate({
                            kind: "updateMemberSkills",
                            roomId: room.roomId,
                            memberId: member.memberId,
                            skills: member.skills.filter((s) => s !== skill),
                          })
                        }
                      >
                        <X className="size-2.5" />
                      </button>
                    </span>
                  ))}
                  <input
                    value={skillDraft[member.memberId] ?? ""}
                    onChange={(e) =>
                      setSkillDraft((prev) => ({ ...prev, [member.memberId]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        const val = (skillDraft[member.memberId] ?? "").trim();
                        if (!val) return;
                        setSkillDraft((prev) => ({ ...prev, [member.memberId]: "" }));
                        void onMutate({
                          kind: "updateMemberSkills",
                          roomId: room.roomId,
                          memberId: member.memberId,
                          skills: [...new Set([...member.skills, val])],
                        });
                      }
                    }}
                    placeholder="+ Skill"
                    className="h-6 w-24 rounded border border-border bg-background px-1.5 text-ui-xs text-foreground"
                  />
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {tab === "tasks" ? (
          <TeamTaskBoardPanel room={room} members={members} tasks={tasks} onMutate={onMutate} />
        ) : null}

        {tab === "memory" ? (
          <TeamMemoryPanel
            roomId={room.roomId}
            members={members}
            memories={memories}
            onMutate={onMutate}
          />
        ) : null}
      </div>
    </aside>
  );
}
