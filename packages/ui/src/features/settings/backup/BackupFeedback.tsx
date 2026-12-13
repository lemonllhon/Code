import type { useGitBackup } from "@/features/settings/backup/hooks/useGitBackup.js";
import type { useAutomaticBackup } from "@/features/settings/backup/hooks/useAutomaticBackup.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function BackupConnectionFeedback({ backup }: { backup: ReturnType<typeof useGitBackup> }) {
  const { intl } = useLCodeIntl();
  const text = (id: string, detail?: string) => intl.formatMessage({ id }, { error: detail ?? "" });
  return (
    <>
      {backup.unavailable || backup.loading ? (
        <SettingsNotice tone="neutral" role="status">
          {text(
            backup.unavailable ? "settings.gitBackup.unavailable" : "settings.gitBackup.loading",
          )}
        </SettingsNotice>
      ) : null}
      {backup.error ? (
        <SettingsNotice tone="destructive" role="alert">
          {text(backup.error.id, backup.error.detail)}
        </SettingsNotice>
      ) : null}
      {backup.notice ? (
        <SettingsNotice tone="info" role="status">
          {text(backup.notice.id, backup.notice.detail)}
        </SettingsNotice>
      ) : null}
    </>
  );
}

export function BackupLifecycleFeedback({
  backup,
}: {
  backup: ReturnType<typeof useAutomaticBackup>;
}) {
  const { intl } = useLCodeIntl();
  return (
    <>
      {backup.error || backup.state?.error ? (
        <SettingsNotice tone="destructive" role="alert">
          {backup.error ?? backup.state?.error}
        </SettingsNotice>
      ) : null}
      {backup.notice ? (
        <SettingsNotice tone="info" role="status">
          {intl.formatMessage({ id: backup.notice })}
        </SettingsNotice>
      ) : null}
    </>
  );
}
