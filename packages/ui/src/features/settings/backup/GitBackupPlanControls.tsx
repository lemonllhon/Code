import { useId } from "react";
import { getGitBackupDestinationSelection } from "@lcode/services";
import type { useGitBackup } from "@/features/settings/backup/hooks/useGitBackup.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { NumberInput } from "@/components/controls/NumberInput.js";
import { Label } from "@/components/ui/label.js";
import { Switch } from "@/components/ui/switch.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { BackupConnectionFeedback } from "./BackupFeedback.js";

export function GitBackupPlanControls({
  connection,
  localEnabled,
  onManage,
}: {
  connection: ReturnType<typeof useGitBackup>;
  localEnabled: boolean;
  onManage: () => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const id = useId();
  const text = (key: string) => intl.formatMessage({ id: `settings.backup.${key}` });
  const { config, draft, status } = connection;
  const busy = Boolean(connection.operation);
  if (!config || !draft)
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <BackupConnectionFeedback backup={connection} />
        <Button size="sm" variant="link" onClick={onManage}>
          {text("manageConnections")}
        </Button>
      </div>
    );
  const selected = getGitBackupDestinationSelection(config);
  return (
    <div className="space-y-3">
      <BackupConnectionFeedback backup={connection} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Label htmlFor={`${id}-enabled`} className="flex items-center gap-2 font-normal">
          <Switch
            id={`${id}-enabled`}
            checked={config.enabled}
            disabled={busy || (!config.enabled && !connection.canEnable)}
            onCheckedChange={(enabled) => void connection.setEnabled(enabled)}
          />
          {text("autoGit")}
        </Label>
        <div className="flex items-center gap-2">
          <Label htmlFor={`${id}-interval`} className="text-ui-caption font-normal">
            {text("interval")}
          </Label>
          <NumberInput
            id={`${id}-interval`}
            data-testid="git-backup-interval"
            min={5}
            max={1440}
            step={1}
            className="w-24"
            value={draft.intervalMinutes}
            disabled={busy}
            onChange={(event) =>
              connection.updateDraft({ ...draft, intervalMinutes: event.target.value })
            }
          />
        </div>
        <Button
          size="sm"
          className="ml-auto"
          disabled={busy}
          onClick={() => void connection.save(true)}
        >
          {text("saveSchedule")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-ui-caption text-foreground-subtle">{text("useLocations")}</span>
        <span className="text-ui-caption text-foreground-subtle">
          {text(localEnabled ? "localOn" : "localOff")}
        </span>
        {(["oss", "minio"] as const).map((provider) => (
          <Label key={provider} className="flex items-center gap-2 font-normal">
            <Checkbox
              checked={selected[provider]}
              disabled={busy || (!selected[provider] && !connection.canEnableDestination(provider))}
              onCheckedChange={(value) =>
                void connection.setDestinationEnabled(provider, value === true)
              }
            />
            {intl.formatMessage({ id: `settings.gitBackup.provider.${provider}` })}
          </Label>
        ))}
        <Button size="sm" variant="link" className="ml-auto" onClick={onManage}>
          {text("manageConnections")}
        </Button>
      </div>
      {status?.nextBackupAt ? (
        <p className="text-ui-caption text-foreground-subtle">
          {text("nextCheck")} ·{" "}
          {new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(
            new Date(status.nextBackupAt),
          )}
        </p>
      ) : null}
    </div>
  );
}
