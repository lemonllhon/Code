import { Button } from "@/components/ui/button.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import type { useLspSettings } from "@/shared/hooks/useLspSettings.js";
import type { useLspProjectMembers } from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function LspMemberSettings({
  members,
  workspacePath,
  settings,
}: {
  members: ReturnType<typeof useLspProjectMembers>;
  workspacePath: string;
  settings: ReturnType<typeof useLspSettings>;
}) {
  const { intl } = useLCodeIntl();
  const message = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `settings.lsp.${key}` }, values);
  const toggleTargets = members.flatMap((member) => {
    if (member.remote) return [];
    const primary = member.workspacePath === workspacePath;
    const status = primary ? settings.snapshot : settings.statuses.get(member.workspacePath);
    return status?.root && status.trusted !== undefined
      ? [{ workspacePath: member.workspacePath, root: status.root, trusted: status.trusted }]
      : [];
  });
  const trustedCount = toggleTargets.filter((item) => item.trusted).length;
  const allTrusted = toggleTargets.length > 0 && trustedCount === toggleTargets.length;
  return (
    <SettingsRow
      label={message("following")}
      description={message("warning")}
      control={
        toggleTargets.length > 1 ? (
          <Button
            size="sm"
            variant="outline"
            disabled={settings.pending}
            onClick={() => settings.setGroupTrusted(toggleTargets, !allTrusted)}
          >
            {message(allTrusted ? "revokeAll" : "authorizeAll")}
          </Button>
        ) : null
      }
      detail={
        <div className="min-w-0 w-full divide-y divide-border/70 rounded-lg border border-border/80 bg-surface/40 px-3">
          {members.map((member) => {
            const primary = !member.remote && member.workspacePath === workspacePath;
            const status = member.remote
              ? undefined
              : primary
                ? settings.snapshot
                : settings.statuses.get(member.workspacePath);
            const memberDepStatus =
              !member.remote && !primary && settings.snapshot?.autoFetchDependencies
                ? settings.statuses.get(member.workspacePath)?.dependencyStatus
                : undefined;
            const trust =
              status?.trusted === undefined
                ? "unknownTrust"
                : status.trusted
                  ? "authorized"
                  : "untrusted";
            return (
              <div key={member.id} className="flex min-w-0 flex-wrap items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1 space-y-0.5 text-ui-sm text-foreground-subtle">
                  {member.label && (
                    <bdi className="font-medium text-foreground">{member.label}</bdi>
                  )}
                  <bdi className="block break-all font-mono text-ui-sm text-foreground">
                    {status?.root ?? member.workspacePath}
                  </bdi>
                  <div>{message(member.remote ? "remoteMember" : trust)}</div>
                  {memberDepStatus ? (
                    <div
                      className={
                        memberDepStatus === "failed"
                          ? "mt-1 flex flex-wrap items-center gap-2 text-ui-sm text-destructive"
                          : "mt-1 flex flex-wrap items-center gap-2 text-ui-sm text-foreground-subtle"
                      }
                      role={memberDepStatus === "failed" ? "alert" : "status"}
                    >
                      <span>{message(`dependencies.${memberDepStatus}`)}</span>
                      {memberDepStatus === "failed" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={settings.pending}
                          onClick={() => settings.retryMemberDependencies(member.workspacePath)}
                        >
                          {message("retryDependencies")}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {status?.root && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={settings.pending}
                    onClick={() =>
                      primary
                        ? settings.change("trusted", !status.trusted)
                        : settings.toggleMember(member.workspacePath)
                    }
                  >
                    {message(status.trusted ? "revoke" : "authorize")}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      }
    />
  );
}
