import { X } from "lucide-react";
import type { CreateTeamRoomMemberInput } from "@lcode/shared";
import { OptionSelect } from "@/components/ui/option-select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { TeamModelSelect } from "./TeamModelSelect.js";
import { TeamSkillPicker } from "./TeamSkillPicker.js";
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
  onRemove,
  onChange,
}: {
  member: CreateTeamRoomMemberInput;
  canRemove: boolean;
  modelOptions: readonly TeamModelOption[];
  availableSkills?: readonly TeamSkillOption[];
  onRemove: () => void;
  onChange: (updater: (m: CreateTeamRoomMemberInput) => CreateTeamRoomMemberInput) => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const selectedModelOption = findTeamModelOption(member.modelSelection, modelOptions);
  const reasoningChoices = selectedModelOption?.reasoningLevels.length
    ? selectedModelOption.reasoningLevels
    : FALLBACK_REASONING_OPTIONS;
  const reasoningOptions = [
    ...(!selectedModelOption?.reasoningLevels.length
      ? [{ value: "", label: t("teamChat.builder.reasoningDefault") }]
      : []),
    ...reasoningChoices.map((lvl) => ({ value: lvl, label: lvl })),
  ];
  const currentReasoning =
    member.modelSelection?.options?.reasoningLevel ??
    selectedModelOption?.defaultReasoningLevel ??
    "";

  return (
    <div
      data-testid={`team-builder-member-row-${member.roleName}`}
      className="flex flex-col gap-3 rounded-xl border border-border/80 bg-background/70 p-3.5 transition-colors hover:border-border"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <TeamMemberAvatar
            avatar={member.avatar ?? member.displayName}
            color={member.color}
            roleName={member.roleName}
            size="sm"
          />
          <span className="text-ui-sm font-semibold text-foreground">{member.displayName}</span>
          {member.isAdmin ? (
            <span className="rounded-md bg-amber-500/14 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
              {t("teamChat.builder.adminBadge")}
            </span>
          ) : null}
          {member.readOnly ? (
            <span className="rounded-md bg-stone-500/12 px-1.5 py-0.5 text-[11px] font-medium text-stone-700 dark:text-stone-300">
              {t("teamChat.builder.readOnlyBadge")}
            </span>
          ) : null}
        </div>
        {canRemove ? (
          <button
            type="button"
            onClick={onRemove}
            className="rounded-md p-1 text-foreground-subtlest transition-colors hover:bg-surface-hover hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-ui-xs text-foreground-muted">
            {t("teamChat.builder.modelLabel")}
          </span>
          <TeamModelSelect
            testId={`team-builder-model-${member.roleName}`}
            ariaLabel={`${member.displayName} ${t("teamChat.builder.modelLabel")}`}
            value={encodeModelSelectionKey(member.modelSelection)}
            modelOptions={modelOptions}
            emptyLabel={t("teamChat.builder.modelDefault")}
            onChange={(nextKey) => {
              const reasoning = member.modelSelection?.options?.reasoningLevel;
              onChange((m) => ({
                ...m,
                modelSelection: decodeModelSelectionKey(nextKey, reasoning, modelOptions),
              }));
            }}
            className="w-full"
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-ui-xs text-foreground-muted">
            {t("teamChat.builder.reasoningLabel")}
          </span>
          <OptionSelect
            label={`${member.displayName} ${t("teamChat.builder.reasoningLabel")}`}
            value={currentReasoning}
            options={reasoningOptions}
            onChange={(nextVal) => {
              const nextLevel = nextVal || undefined;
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
            className="h-8 w-full rounded-lg text-ui-xs"
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-ui-xs text-foreground-muted">
            {t("teamChat.builder.fallbackLabel")}
          </span>
          <TeamModelSelect
            testId={`team-builder-fallback-${member.roleName}`}
            ariaLabel={`${member.displayName} ${t("teamChat.builder.fallbackLabel")}`}
            value={encodeModelSelectionKey(member.fallbackSelection)}
            modelOptions={modelOptions}
            emptyLabel={t("teamChat.builder.fallbackNone")}
            onChange={(nextKey) =>
              onChange((m) => ({
                ...m,
                fallbackSelection: decodeModelSelectionKey(nextKey, undefined, modelOptions),
              }))
            }
            className="w-full"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-ui-xs text-foreground-muted">
          {t("teamChat.builder.skillsLabel")}:
        </span>
        {(member.skills ?? []).map((skill) => (
          <span
            key={skill}
            className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-surface-subtle/80 px-2 py-0.5 text-ui-xs text-foreground"
          >
            {skill}
            <button
              type="button"
              className="text-foreground-subtlest hover:text-foreground"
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
        <TeamSkillPicker
          testId={`team-builder-skill-select-${member.roleName}`}
          selectedSkills={member.skills ?? []}
          availableSkills={availableSkills}
          onAddSkill={(picked) =>
            onChange((m) => ({
              ...m,
              skills: [...new Set([...(m.skills ?? []), picked])],
            }))
          }
          placeholder={t("teamChat.builder.skillsPlaceholder")}
        />
      </div>
    </div>
  );
}
