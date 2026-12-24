import { Trash2, X } from "lucide-react";
import type { TeamMember, TeamRoomControlInput, TeamRoomMutation } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { TeamModelSelect } from "./TeamModelSelect.js";
import { TeamSkillPicker } from "./TeamSkillPicker.js";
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

const MEMBER_STATUS_TEXT_COLOR: Readonly<Partial<Record<TeamMember["status"], string>>> = {
  working: "text-emerald-700 dark:text-emerald-400",
  rate_limited: "text-amber-700 dark:text-amber-400",
  awaiting_approval: "text-red-600 dark:text-red-400",
  paused: "text-amber-700 dark:text-amber-400",
  failed: "text-red-600 dark:text-red-400",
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
  const selectedModelOption = findTeamModelOption(member.modelSelection, modelOptions);
  const reasoningChoices = selectedModelOption?.reasoningLevels ?? [];
  const issue = teamMemberIssue(member);
  const observing = issue === "observation";
  const statusLabel = t(
    observing || issue === "session" ? checkpointTitles[issue] : MEMBER_STATUS_I18N[member.status],
  );
  const currentReasoning =
    member.modelSelection?.options?.reasoningLevel ??
    selectedModelOption?.defaultReasoningLevel ??
    reasoningChoices[0] ??
    "";

  return (
    <div
      data-testid={`team-member-card-${member.roleName}`}
      className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-background/75 p-3 transition-colors hover:border-border"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <TeamMemberAvatar
            avatar={member.avatar}
            color={member.color}
            roleName={member.roleName}
            status={member.status}
            size="sm"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-ui-sm font-semibold text-foreground">
                {member.displayName}
              </span>
              {member.isAdmin ? (
                <span className="shrink-0 rounded-md bg-amber-500/14 px-1.5 py-px text-[10px] font-medium text-amber-800 dark:text-amber-300">
                  {t("teamChat.builder.adminBadge")}
                </span>
              ) : null}
              {member.readOnly ? (
                <span className="shrink-0 rounded-md bg-stone-500/12 px-1.5 py-px text-[10px] font-medium text-stone-700 dark:text-stone-300">
                  {t("teamChat.builder.readOnlyBadge")}
                </span>
              ) : null}
            </div>
            <div
              className={cn(
                "text-ui-xs text-foreground-subtlest",
                MEMBER_STATUS_TEXT_COLOR[member.status],
              )}
            >
              {statusLabel}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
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
              className="rounded-md p-1 text-foreground-subtlest transition-colors hover:bg-surface-hover hover:text-destructive"
            >
              <Trash2 className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <TeamModelSelect
          testId={`team-member-model-select-${member.roleName}`}
          ariaLabel={`${member.displayName} ${t("teamChat.builder.modelLabel")}`}
          disabled={observing}
          size="xs"
          align="end"
          value={encodeModelSelectionKey(member.modelSelection)}
          modelOptions={modelOptions}
          emptyLabel={t("teamChat.builder.modelDefault")}
          onChange={(nextKey) =>
            void onMutate({
              kind: "updateMemberModel",
              roomId,
              memberId: member.memberId,
              modelSelection: decodeModelSelectionKey(nextKey, undefined, modelOptions) ?? null,
            })
          }
          className="min-w-0 flex-1"
        />
        {member.modelSelection && reasoningChoices.length > 1 ? (
          <OptionSelect
            testId={`team-member-reasoning-select-${member.roleName}`}
            label={`${member.displayName} ${t("teamChat.builder.reasoningLabel")}`}
            disabled={observing}
            size="sm"
            value={currentReasoning}
            options={reasoningChoices.map((lvl) => ({ value: lvl, label: lvl }))}
            onChange={(nextLevel) => {
              if (!member.modelSelection) return;
              void onMutate({
                kind: "updateMemberModel",
                roomId,
                memberId: member.memberId,
                modelSelection: {
                  ...member.modelSelection,
                  options: {
                    ...member.modelSelection.options,
                    reasoningLevel: nextLevel,
                  },
                },
              });
            }}
            className="h-7 w-[72px] shrink-0 rounded-lg px-2 text-ui-xs"
          />
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        <span className="shrink-0 text-[11px] text-foreground-subtlest">
          {t("teamChat.room.fallbackModelShort")}
        </span>
        <TeamModelSelect
          testId={`team-member-fallback-select-${member.roleName}`}
          ariaLabel={`${member.displayName} ${t("teamChat.builder.fallbackLabel")}`}
          disabled={observing}
          size="xs"
          align="end"
          value={encodeModelSelectionKey(member.fallbackSelection)}
          modelOptions={modelOptions}
          emptyLabel={t("teamChat.builder.fallbackNone")}
          onChange={(nextKey) =>
            void onMutate({
              kind: "updateMemberModel",
              roomId,
              memberId: member.memberId,
              fallbackSelection: decodeModelSelectionKey(nextKey, undefined, modelOptions) ?? null,
            })
          }
          className="min-w-0 flex-1 bg-transparent"
        />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {member.skills.map((skill) => (
          <span
            key={skill}
            className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-surface-subtle/80 px-2 py-0.5 text-ui-xs text-foreground"
          >
            {skill}
            <button
              type="button"
              className="text-foreground-subtlest transition-colors hover:text-foreground"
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
        <TeamSkillPicker
          testId={`team-member-skill-select-${member.roleName}`}
          selectedSkills={member.skills}
          availableSkills={availableSkills}
          disabled={observing}
          onAddSkill={(picked) =>
            void onMutate({
              kind: "updateMemberSkills",
              roomId,
              memberId: member.memberId,
              skills: [...new Set([...member.skills, picked])],
            })
          }
          placeholder={t("teamChat.builder.skillsPlaceholder")}
        />
      </div>
    </div>
  );
}
