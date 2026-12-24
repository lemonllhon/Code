import type {
  CreateTeamRoomMemberInput,
  ParseQuickTeamProjectCandidate,
  QuickTeamDraft,
  TeamWorkspaceIsolation,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { TeamModelSelect } from "./TeamModelSelect.js";
import { encodeModelSelectionKey, type TeamModelOption } from "./teamChatModels.js";

export function TeamQuickDraftCard({
  draft,
  draftRoomName,
  draftProjectKey,
  draftIsolation,
  draftMembers,
  projects,
  modelOptions,
  creating,
  onRoomNameChange,
  onProjectKeyChange,
  onIsolationChange,
  onMemberModelChange,
  onCancel,
  onConfirm,
}: {
  draft: QuickTeamDraft;
  draftRoomName: string;
  draftProjectKey: string;
  draftIsolation: TeamWorkspaceIsolation;
  draftMembers: readonly CreateTeamRoomMemberInput[];
  projects: readonly ParseQuickTeamProjectCandidate[];
  modelOptions: readonly TeamModelOption[];
  creating: boolean;
  onRoomNameChange: (value: string) => void;
  onProjectKeyChange: (value: string) => void;
  onIsolationChange: (value: TeamWorkspaceIsolation) => void;
  onMemberModelChange: (index: number, encodedKey: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });

  return (
    <div
      data-testid="team-chat-quick-confirm"
      className="mt-4 rounded-lg border border-border bg-background p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ui-sm font-semibold text-foreground">
          {t("teamChat.hub.confirmTitle")}
        </span>
        <span className="rounded-full bg-surface-subtle px-2.5 py-0.5 text-ui-xs text-foreground-muted">
          {draft.projectMatchReason}
        </span>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-ui-xs text-foreground-muted">{t("teamChat.builder.roomName")}</span>
          <Input
            value={draftRoomName}
            onChange={(e) => onRoomNameChange(e.target.value)}
            className="text-ui-sm"
          />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-ui-xs text-foreground-muted">
            {t("teamChat.builder.projectLabel")}
          </span>
          <OptionSelect
            testId="quick-draft-project-select"
            label={t("teamChat.builder.projectLabel")}
            value={draftProjectKey}
            onChange={onProjectKeyChange}
            options={[
              { value: "", label: t("teamChat.builder.projectFreeOption") },
              ...projects.map((p) => ({ value: p.workspaceKey, label: p.label })),
            ]}
            className="h-9 w-full rounded-lg text-ui-sm"
          />
        </div>
        {draftProjectKey ? (
          <div className="flex flex-col gap-1">
            <span className="text-ui-xs text-foreground-muted">
              {t("teamChat.builder.isolationLabel")}
            </span>
            <OptionSelect
              testId="quick-draft-isolation-select"
              label={t("teamChat.builder.isolationLabel")}
              value={draftIsolation}
              onChange={(val) => onIsolationChange(val as TeamWorkspaceIsolation)}
              options={[
                { value: "shared", label: t("teamChat.builder.isolationShared") },
                { value: "worktree", label: t("teamChat.builder.isolationWorktree") },
              ]}
              className="h-9 w-full rounded-lg text-ui-sm"
            />
          </div>
        ) : null}
      </div>

      <div className="mt-3 flex flex-col gap-2">
        {draftMembers.map((member, idx) => (
          <div
            key={`${member.roleName}_${idx}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-surface-subtle/50 px-3 py-2"
          >
            <div className="flex items-center gap-2">
              <TeamMemberAvatar
                avatar={member.avatar ?? member.displayName}
                color={member.color}
                roleName={member.roleName}
                size="sm"
              />
              <span className="text-ui-sm font-medium text-foreground">{member.displayName}</span>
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
            <TeamModelSelect
              ariaLabel={`${member.displayName} ${t("teamChat.builder.modelLabel")}`}
              size="sm"
              align="end"
              value={encodeModelSelectionKey(member.modelSelection)}
              modelOptions={modelOptions}
              emptyLabel={t("teamChat.builder.modelDefault")}
              onChange={(nextKey) => onMemberModelChange(idx, nextKey)}
              className="w-full max-w-[260px]"
            />
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("teamChat.hub.confirmCancel")}
        </Button>
        <Button
          size="sm"
          data-testid="team-chat-quick-confirm-btn"
          disabled={creating}
          onClick={onConfirm}
        >
          {t("teamChat.hub.confirmCreate")}
        </Button>
      </div>
    </div>
  );
}
