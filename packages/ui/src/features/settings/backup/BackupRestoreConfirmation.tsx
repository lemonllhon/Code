import type { useAutomaticBackup } from "@/features/settings/backup/hooks/useAutomaticBackup.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from "@/components/ui/dialog.js";

export function BackupRestoreConfirmation({
  backup,
}: {
  backup: ReturnType<typeof useAutomaticBackup>;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `settings.backup.${id}` });
  return (
    <Dialog
      open={Boolean(backup.preview)}
      onOpenChange={(open) => {
        if (!open) backup.setPreview(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{text("confirmRestore")}</DialogTitle>
          <DialogDescription>{text("confirmRestoreNote")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-2">
          <ul className="space-y-2 text-ui-base">
            {backup.preview?.changes.map((change) => (
              <li key={`${change.id}:${change.action}`} className="break-words">
                {text(`action.${change.action}`)} · {change.label}
              </li>
            ))}
          </ul>
          {backup.preview?.warnings.map((warning) => (
            <p key={warning} className="break-words text-ui-caption text-warning">
              {warning}
            </p>
          ))}
          {backup.error ? (
            <p role="alert" className="text-ui-caption text-destructive">
              {backup.error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={backup.busy} onClick={() => backup.setPreview(null)}>
            {text("cancel")}
          </Button>
          <Button disabled={backup.busy} onClick={() => void backup.restore()}>
            {text("confirmRestore")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
