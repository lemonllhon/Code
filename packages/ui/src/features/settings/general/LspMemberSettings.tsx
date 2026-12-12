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
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
  return (
    <SettingsRow
      label={message("following")}
      description={message("warning")}
      controlLayout="wide"
      control={
        <div className="min-w-0 w-full divide-y divide-border">
          {members.map((member) => {
            const primary = !member.remote && member.workspacePath === workspacePath;
            const status = member.remote
              ? undefined
              : primary
                ? settings.snapshot
                : settings.statuses.get(member.workspacePath);
            const trust =
              status?.trusted === undefined
                ? "unknownTrust"
                : status.trusted
                  ? "authorized"
                  : "untrusted";
            return (
              <div key={member.id} className="flex min-w-0 items-center gap-3 py-2">
                <div className="min-w-0 flex-1 text-ui-caption text-foreground-subtle">
                  {member.label && <bdi>{member.label}</bdi>}
                  <bdi className="block font-mono text-foreground">
                    {status?.root ?? member.workspacePath}
                  </bdi>
                  {message(member.remote ? "remoteMember" : trust)}
                </div>
                {status?.root && (
                  <Button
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
