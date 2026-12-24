import { useState } from "react";
import { BookMarked, FolderGit2, ListTodo, Plus, Square, Users } from "lucide-react";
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
import { OptionSelect } from "@/components/ui/option-select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { TeamAddMemberInline } from "./TeamAddMemberInline.js";
import { TeamMemoryPanel } from "./TeamMemoryPanel.js";
import { TeamRoomGitCard } from "./TeamRoomGitCard.js";
import { TeamRoomMemberCard } from "./TeamRoomMemberCard.js";
import { TeamTaskBoardPanel } from "./TeamTaskBoardPanel.js";
import {
  buildProjectBindingFromCandidate,
  type TeamModelOption,
  type TeamRoleTemplate,
} from "./teamChatModels.js";
import type { TeamSkillOption } from "./useTeamChatCatalogs.js";
import { useTeamBindingChange } from "./useTeamChat.js";

export interface TeamRoomRightPanelProps {
  room: TeamRoom;
  members: readonly TeamMember[];
  tasks: readonly TeamTask[];
  memories: readonly TeamMemoryEntry[];
  projects: readonly ParseQuickTeamProjectCandidate[];
  modelOptions: readonly TeamModelOption[];
  extraRoles?: readonly TeamRoleTemplate[];
  availableSkills?: readonly TeamSkillOption[];
  onMutate: (mutation: TeamRoomMutation) => Promise<void>;
  onControl: (control: TeamRoomControlInput) => Promise<void>;
}

export function TeamRoomRightPanel({
  room,
  members,
  tasks,
  memories,
  projects,
  modelOptions,
  extraRoles = [],
  availableSkills = [],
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
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const commitBindingChange = useTeamBindingChange();
  const active = (member: TeamMember) =>
    member.status === "working" || member.status === "awaiting_approval";
  const busy = members.some(active);

  const handleBindProject = async () => {
    const candidate = projects.find((p) => p.workspaceKey === bindKey);
    const project = buildProjectBindingFromCandidate(candidate, bindIsolation);
    if (
      await commitBindingChange(onMutate({ kind: "bindProject", roomId: room.roomId, project }))
    ) {
      setBindOpen(false);
    }
  };

  return (
    <aside
      data-testid="team-room-right-panel"
      className="flex h-full min-h-0 flex-col bg-surface-subtle/40"
    >
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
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
                  disabled={busy}
                  onClick={() => setBindOpen((v) => !v)}
                  className="h-6 px-2 text-ui-xs"
                >
                  {t("teamChat.room.bindProjectBtn")}
                </Button>
              </div>
              <div className="mt-1 truncate text-ui-xs text-foreground-muted">
                {room.project
                  ? `${room.project.projectLabel ?? room.project.workspacePath} (${room.project.isolation})`
                  : t("teamChat.nav.freeGroupTag")}
              </div>
              {bindOpen ? (
                <div className="mt-2 flex flex-col gap-2 border-t border-border pt-2">
                  <OptionSelect
                    testId="team-bind-project-select"
                    label={t("teamChat.builder.projectLabel")}
                    size="sm"
                    value={bindKey}
                    onChange={setBindKey}
                    options={[
                      { value: "", label: t("teamChat.builder.projectFreeOption") },
                      ...projects.map((p) => ({ value: p.workspaceKey, label: p.label })),
                    ]}
                    className="h-8 w-full rounded-lg text-ui-xs"
                  />
                  {bindKey ? (
                    <OptionSelect
                      label={t("teamChat.builder.isolationLabel")}
                      size="sm"
                      value={bindIsolation}
                      onChange={(val) => setBindIsolation(val as TeamWorkspaceIsolation)}
                      options={[
                        { value: "shared", label: t("teamChat.builder.isolationShared") },
                        { value: "worktree", label: t("teamChat.builder.isolationWorktree") },
                      ]}
                      className="h-8 w-full rounded-lg text-ui-xs"
                    />
                  ) : null}
                  <Button
                    size="sm"
                    data-testid="team-bind-project-confirm"
                    disabled={busy}
                    onClick={() => void handleBindProject()}
                    className="h-7 text-ui-xs"
                  >
                    {t("teamChat.room.bindProjectBtn")}
                  </Button>
                </div>
              ) : null}
            </div>

            <TeamRoomGitCard project={room.project} />

            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-ui-xs font-semibold text-foreground-muted">
                {t("teamChat.room.tabMembers")} ({members.length})
              </span>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="team-add-member-toggle"
                  onClick={() => setAddMemberOpen((v) => !v)}
                  className="h-6 gap-1 px-2 text-ui-xs"
                >
                  <Plus className="size-3" />
                  {t("teamChat.room.addMemberBtn")}
                </Button>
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
            </div>

            {addMemberOpen ? (
              <TeamAddMemberInline
                existingMembers={members}
                extraRoles={extraRoles}
                modelOptions={modelOptions}
                onAdd={async (member) => {
                  await onMutate({ kind: "addMember", roomId: room.roomId, member });
                }}
                onClose={() => setAddMemberOpen(false)}
              />
            ) : null}

            {members.map((member) => (
              <TeamRoomMemberCard
                key={member.memberId}
                roomId={room.roomId}
                member={member}
                canRemove={members.length > 1 && !member.isAdmin && !active(member)}
                modelOptions={modelOptions}
                availableSkills={availableSkills}
                onMutate={async (mutation) => {
                  if (mutation.kind === "removeMember")
                    await commitBindingChange(onMutate(mutation));
                  else await onMutate(mutation);
                }}
                onControl={onControl}
              />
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
