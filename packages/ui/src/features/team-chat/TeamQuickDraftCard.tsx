import type {
  CreateTeamRoomMemberInput,
  ParseQuickTeamProjectCandidate,
  QuickTeamDraft,
  TeamWorkspaceIsolation,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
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
        <label className="flex flex-col gap-1">
          <span className="text-ui-xs text-foreground-muted">
            {t("teamChat.builder.projectLabel")}
          </span>
          <select
            data-testid="quick-draft-project-select"
            value={draftProjectKey}
            onChange={(e) => onProjectKeyChange(e.target.value)}
            className="h-9 rounded-md border border-border bg-background px-2.5 text-ui-sm text-foreground"
          >
            <option value="">{t("teamChat.builder.projectFreeOption")}</option>
            {projects.map((p) => (
              <option key={p.workspaceKey} value={p.workspaceKey}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {draftProjectKey ? (
          <label className="flex flex-col gap-1">
            <span className="text-ui-xs text-foreground-muted">
              {t("teamChat.builder.isolationLabel")}
            </span>
            <select
              data-testid="quick-draft-isolation-select"
              value={draftIsolation}
              onChange={(e) => onIsolationChange(e.target.value as TeamWorkspaceIsolation)}
              className="h-9 rounded-md border border-border bg-background px-2.5 text-ui-sm text-foreground"
            >
              <option value="shared">{t("teamChat.builder.isolationShared")}</option>
              <option value="worktree">{t("teamChat.builder.isolationWorktree")}</option>
            </select>
          </label>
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
                size="sm"
              />
              <span className="text-ui-sm font-medium text-foreground">{member.displayName}</span>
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
            <select
              aria-label={`${member.displayName} ${t("teamChat.builder.modelLabel")}`}
              value={encodeModelSelectionKey(member.modelSelection)}
              onChange={(e) => onMemberModelChange(idx, e.target.value)}
              className="h-8 max-w-full rounded border border-border bg-background px-2 text-ui-xs text-foreground"
            >
              <option value="">{t("teamChat.builder.modelDefault")}</option>
              {modelOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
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
