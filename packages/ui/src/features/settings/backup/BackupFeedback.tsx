import type { useGitBackup } from "@/features/settings/backup/hooks/useGitBackup.js";
import type { useAutomaticBackup } from "@/features/settings/backup/hooks/useAutomaticBackup.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function BackupConnectionFeedback({ backup }: { backup: ReturnType<typeof useGitBackup> }) {
  const { intl } = useLCodeIntl();
  const text = (id: string, detail?: string) => intl.formatMessage({ id }, { error: detail ?? "" });
  return (
    <>
      {backup.unavailable || backup.loading ? (
        <p role="status" className="text-ui-caption text-foreground-subtle">
          {text(
            backup.unavailable ? "settings.gitBackup.unavailable" : "settings.gitBackup.loading",
          )}
        </p>
      ) : null}
      {backup.error ? (
        <p role="alert" className="break-words text-ui-caption text-destructive">
          {text(backup.error.id, backup.error.detail)}
        </p>
      ) : null}
      {backup.notice ? (
        <p role="status" className="break-words text-ui-caption text-foreground-subtle">
          {text(backup.notice.id, backup.notice.detail)}
        </p>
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
        <p role="alert" className="break-words text-ui-caption text-destructive">
          {backup.error ?? backup.state?.error}
        </p>
      ) : null}
      {backup.notice ? (
        <p role="status" className="text-ui-caption text-foreground-subtle">
          {intl.formatMessage({ id: backup.notice })}
        </p>
      ) : null}
    </>
  );
}
