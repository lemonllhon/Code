import { X } from "lucide-react";
import type { CreateTeamRoomMemberInput } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import {
  decodeModelSelectionKey,
  encodeModelSelectionKey,
  findTeamModelOption,
  type TeamModelOption,
} from "./teamChatModels.js";

import type { TeamSkillOption } from "./useTeamChatCatalogs.js";

const FALLBACK_REASONING_OPTIONS = ["low", "medium", "high"] as const;

export function TeamBuilderMemberCard({
  member,
  canRemove,
  modelOptions,
  availableSkills = [],
  skillDraft,
  onSkillDraftChange,
  onAddSkill,
  onRemove,
  onChange,
}: {
  member: CreateTeamRoomMemberInput;
  canRemove: boolean;
  modelOptions: readonly TeamModelOption[];
  availableSkills?: readonly TeamSkillOption[];
  skillDraft: string;
  onSkillDraftChange: (value: string) => void;
  onAddSkill: () => void;
  onRemove: () => void;
  onChange: (updater: (m: CreateTeamRoomMemberInput) => CreateTeamRoomMemberInput) => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const selectedModelOption = findTeamModelOption(member.modelSelection, modelOptions);
  const reasoningChoices = selectedModelOption?.reasoningLevels.length
    ? selectedModelOption.reasoningLevels
    : FALLBACK_REASONING_OPTIONS;

  return (
    <div
      data-testid={`team-builder-member-row-${member.roleName}`}
      className="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-surface-subtle/40 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TeamMemberAvatar
            avatar={member.avatar ?? member.displayName}
            color={member.color}
            size="sm"
          />
          <span className="text-ui-sm font-semibold text-foreground">{member.displayName}</span>
          {member.isAdmin ? (
            <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-ui-xs text-blue-600 dark:text-blue-400">
              {t("teamChat.builder.adminBadge")}
            </span>
          ) : null}
          {member.readOnly ? (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-ui-xs text-amber-700 dark:text-amber-300">
              {t("teamChat.builder.readOnlyBadge")}
            </span>
          ) : null}
        </div>
        {canRemove ? (
          <button
            type="button"
            onClick={onRemove}
            className="rounded p-1 text-foreground-subtlest hover:bg-surface-hover hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-ui-xs text-foreground-muted">
            {t("teamChat.builder.modelLabel")}
          </span>
          <select
            data-testid={`team-builder-model-${member.roleName}`}
            value={encodeModelSelectionKey(member.modelSelection)}
            onChange={(e) => {
              const reasoning = member.modelSelection?.options?.reasoningLevel;
              onChange((m) => ({
                ...m,
                modelSelection: decodeModelSelectionKey(e.target.value, reasoning, modelOptions),
              }));
            }}
            className="h-8 rounded border border-border bg-background px-2 text-ui-xs text-foreground"
          >
            <option value="">{t("teamChat.builder.modelDefault")}</option>
            {modelOptions.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-ui-xs text-foreground-muted">
            {t("teamChat.builder.reasoningLabel")}
          </span>
          <select
            value={
              member.modelSelection?.options?.reasoningLevel ??
              selectedModelOption?.defaultReasoningLevel ??
              ""
            }
            onChange={(e) => {
              const nextLevel = e.target.value || undefined;
              onChange((m) => ({
                ...m,
                modelSelection: m.modelSelection
                  ? {
                      ...m.modelSelection,
                      ...(nextLevel
                        ? { options: { ...m.modelSelection.options, reasoningLevel: nextLevel } }
                        : { options: undefined }),
                    }
                  : undefined,
              }));
            }}
            className="h-8 rounded border border-border bg-background px-2 text-ui-xs text-foreground"
          >
            {!selectedModelOption?.reasoningLevels.length ? (
              <option value="">{t("teamChat.builder.reasoningDefault")}</option>
            ) : null}
            {reasoningChoices.map((lvl) => (
              <option key={lvl} value={lvl}>
                {lvl}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-ui-xs text-foreground-muted">
            {t("teamChat.builder.fallbackLabel")}
          </span>
          <select
            data-testid={`team-builder-fallback-${member.roleName}`}
            value={encodeModelSelectionKey(member.fallbackSelection)}
            onChange={(e) =>
              onChange((m) => ({
                ...m,
                fallbackSelection: decodeModelSelectionKey(e.target.value, undefined, modelOptions),
              }))
            }
            className="h-8 rounded border border-border bg-background px-2 text-ui-xs text-foreground"
          >
            <option value="">{t("teamChat.builder.fallbackNone")}</option>
            {modelOptions.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-ui-xs text-foreground-muted">
          {t("teamChat.builder.skillsLabel")}:
        </span>
        {(member.skills ?? []).map((skill) => (
          <span
            key={skill}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-ui-xs text-foreground"
          >
            {skill}
            <button
              type="button"
              onClick={() =>
                onChange((m) => ({
                  ...m,
                  skills: (m.skills ?? []).filter((s) => s !== skill),
                }))
              }
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
        {availableSkills.length > 0 ? (
          <select
            data-testid={`team-builder-skill-select-${member.roleName}`}
            value=""
            onChange={(e) => {
              const picked = e.target.value;
              if (!picked) return;
              onChange((m) => ({
                ...m,
                skills: [...new Set([...(m.skills ?? []), picked])],
              }));
            }}
            className="h-7 max-w-[170px] rounded border border-border bg-background px-2 text-ui-xs text-foreground"
          >
            <option value="">{t("teamChat.room.selectSkillPlaceholder")}</option>
            {availableSkills
              .filter((s) => !(member.skills ?? []).includes(s.name))
              .map((skill) => (
                <option key={skill.id} value={skill.name}>
                  {skill.name}
                </option>
              ))}
          </select>
        ) : null}
        <input
          value={skillDraft}
          onChange={(e) => onSkillDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onAddSkill();
            }
          }}
          placeholder={t("teamChat.builder.skillsPlaceholder")}
          className="h-7 min-w-[140px] rounded border border-border bg-background px-2 text-ui-xs text-foreground"
        />
      </div>
    </div>
  );
}
