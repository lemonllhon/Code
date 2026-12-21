import { useState } from "react";
import { Trash2, X } from "lucide-react";
import type { TeamMember, TeamRoomControlInput, TeamRoomMutation } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { checkpointTitles, teamMemberIssue } from "./teamCheckpointView.js";
import {
  decodeModelSelectionKey,
  encodeModelSelectionKey,
  findTeamModelOption,
  type TeamModelOption,
} from "./teamChatModels.js";
import type { TeamSkillOption } from "./useTeamChatCatalogs.js";

const MEMBER_STATUS_I18N: Record<TeamMember["status"], string> = {
  idle: "teamChat.room.memberStatusIdle",
  working: "teamChat.room.memberStatusWorking",
  done: "teamChat.room.memberStatusDone",
  rate_limited: "teamChat.room.memberStatusRateLimited",
  awaiting_approval: "teamChat.room.memberStatusAwaitingApproval",
  paused: "teamChat.room.memberStatusPaused",
  failed: "teamChat.room.memberStatusFailed",
};

export function TeamRoomMemberCard({
  roomId,
  member,
  canRemove,
  modelOptions,
  availableSkills,
  onMutate,
  onControl,
}: {
  roomId: string;
  member: TeamMember;
  canRemove: boolean;
  modelOptions: readonly TeamModelOption[];
  availableSkills: readonly TeamSkillOption[];
  onMutate: (mutation: TeamRoomMutation) => Promise<void>;
  onControl: (control: TeamRoomControlInput) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [skillDraft, setSkillDraft] = useState("");
  const selectedModelOption = findTeamModelOption(member.modelSelection, modelOptions);
  const reasoningChoices = selectedModelOption?.reasoningLevels ?? [];
  const issue = teamMemberIssue(member);
  const observing = issue === "observation";

  return (
    <div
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
              {t(
                observing || issue === "session"
                  ? checkpointTitles[issue]
                  : MEMBER_STATUS_I18N[member.status],
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {member.status === "working" ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void onControl({ action: "stopMember", roomId, memberId: member.memberId })
              }
              className="h-6 px-2 text-ui-xs text-destructive"
            >
              {t("teamChat.room.stopMember")}
            </Button>
          ) : null}
          {canRemove ? (
            <button
              type="button"
              data-testid={`team-remove-member-${member.roleName}`}
              aria-label={t("teamChat.room.removeMemberBtn")}
              onClick={() =>
                void onMutate({ kind: "removeMember", roomId, memberId: member.memberId })
              }
              className="rounded p-1 text-foreground-subtlest hover:bg-surface-hover hover:text-destructive"
            >
              <Trash2 className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <select
          data-testid={`team-member-model-select-${member.roleName}`}
          disabled={observing}
          aria-label={`${member.displayName} ${t("teamChat.builder.modelLabel")}`}
          value={encodeModelSelectionKey(member.modelSelection)}
          onChange={(e) =>
            void onMutate({
              kind: "updateMemberModel",
              roomId,
              memberId: member.memberId,
              modelSelection:
                decodeModelSelectionKey(e.target.value, undefined, modelOptions) ?? null,
            })
          }
          className="h-7 min-w-0 flex-1 rounded border border-border bg-surface-subtle/50 px-2 text-ui-xs text-foreground"
        >
          <option value="">{t("teamChat.builder.modelDefault")}</option>
          {modelOptions.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.label}
            </option>
          ))}
        </select>
        {member.modelSelection && reasoningChoices.length > 1 ? (
          <select
            data-testid={`team-member-reasoning-select-${member.roleName}`}
            disabled={observing}
            aria-label={`${member.displayName} ${t("teamChat.builder.reasoningLabel")}`}
            value={
              member.modelSelection.options?.reasoningLevel ??
              selectedModelOption?.defaultReasoningLevel ??
              reasoningChoices[0] ??
              ""
            }
            onChange={(e) => {
              if (!member.modelSelection) return;
              void onMutate({
                kind: "updateMemberModel",
                roomId,
                memberId: member.memberId,
                modelSelection: {
                  ...member.modelSelection,
                  options: {
                    ...member.modelSelection.options,
                    reasoningLevel: e.target.value,
                  },
                },
              });
            }}
            className="h-7 w-20 shrink-0 rounded border border-border bg-surface-subtle/50 px-1.5 text-ui-xs text-foreground"
          >
            {reasoningChoices.map((lvl) => (
              <option key={lvl} value={lvl}>
                {lvl}
              </option>
            ))}
          </select>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5">
        <span className="shrink-0 text-ui-xs text-foreground-subtlest">
          {t("teamChat.room.fallbackModelShort")}:
        </span>
        <select
          data-testid={`team-member-fallback-select-${member.roleName}`}
          disabled={observing}
          aria-label={`${member.displayName} ${t("teamChat.builder.fallbackLabel")}`}
          value={encodeModelSelectionKey(member.fallbackSelection)}
          onChange={(e) =>
            void onMutate({
              kind: "updateMemberModel",
              roomId,
              memberId: member.memberId,
              fallbackSelection:
                decodeModelSelectionKey(e.target.value, undefined, modelOptions) ?? null,
            })
          }
          className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-ui-xs text-foreground"
        >
          <option value="">{t("teamChat.builder.fallbackNone")}</option>
          {modelOptions.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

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
                  roomId,
                  memberId: member.memberId,
                  skills: member.skills.filter((s) => s !== skill),
                })
              }
            >
              <X className="size-2.5" />
            </button>
          </span>
        ))}
        {availableSkills.length > 0 ? (
          <select
            data-testid={`team-member-skill-select-${member.roleName}`}
            value=""
            onChange={(e) => {
              const picked = e.target.value;
              if (!picked) return;
              void onMutate({
                kind: "updateMemberSkills",
                roomId,
                memberId: member.memberId,
                skills: [...new Set([...member.skills, picked])],
              });
            }}
            className="h-6 max-w-[130px] rounded border border-border bg-background px-1 text-ui-xs text-foreground"
          >
            <option value="">+ Skill</option>
            {availableSkills
              .filter((s) => !member.skills.includes(s.name))
              .map((skill) => (
                <option key={skill.id} value={skill.name}>
                  {skill.name}
                </option>
              ))}
          </select>
        ) : null}
        <input
          value={skillDraft}
          onChange={(e) => setSkillDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              const val = skillDraft.trim();
              if (!val) return;
              setSkillDraft("");
              void onMutate({
                kind: "updateMemberSkills",
                roomId,
                memberId: member.memberId,
                skills: [...new Set([...member.skills, val])],
              });
            }
          }}
          placeholder="+ Skill"
          className="h-6 w-20 rounded border border-border bg-background px-1.5 text-ui-xs text-foreground"
        />
      </div>
    </div>
  );
}
