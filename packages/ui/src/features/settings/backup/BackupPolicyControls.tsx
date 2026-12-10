import { useId } from "react";
import type { BackupSelection } from "@lcode/services";
import type { useAutomaticBackup } from "@/features/settings/backup/hooks/useAutomaticBackup.js";
import type { useGitBackup } from "@/features/settings/backup/hooks/useGitBackup.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { NumberInput } from "@/components/controls/NumberInput.js";
import { Label } from "@/components/ui/label.js";
import { Switch } from "@/components/ui/switch.js";
import { Checkbox } from "@/components/ui/checkbox.js";

export function BackupPolicyControls({
  backup,
  connection,
  selection,
  onManage,
}: {
  backup: ReturnType<typeof useAutomaticBackup>;
  connection: ReturnType<typeof useGitBackup>;
  selection?: BackupSelection;
  onManage: () => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const id = useId();
  const text = (key: string) => intl.formatMessage({ id: `settings.backup.${key}` });
  const draft = backup.draft;
  if (!draft) return null;
  const update = (patch: Partial<typeof draft.providers>) =>
    backup.setDraft({ ...draft, providers: { ...draft.providers, ...patch } });
  return (
    <div className="space-y-3" data-testid="backup-policy">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Label htmlFor={`${id}-enabled`} className="flex items-center gap-2 font-normal">
          <Switch
            id={`${id}-enabled`}
            checked={draft.providers.enabled}
            disabled={backup.busy}
            onCheckedChange={(enabled) => update({ enabled })}
          />
          {text("autoProviders")}
        </Label>
        <div className="flex items-center gap-2">
          <Label htmlFor={`${id}-interval`} className="text-ui-caption font-normal">
            {text("interval")}
          </Label>
          <NumberInput
            id={`${id}-interval`}
            min={5}
            max={1440}
            className="w-24"
            value={draft.providers.intervalMinutes}
            disabled={backup.busy}
            onChange={(event) => update({ intervalMinutes: Number(event.target.value) })}
          />
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={backup.busy}
            onClick={() =>
              void backup.save(
                { ...draft, providers: { ...draft.providers, selection: selection ?? null } },
                "providers",
              )
            }
          >
            {text("save")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={backup.busy}
            onClick={() => void backup.resetPolicy("providers")}
          >
            {text("reloadPolicy")}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-ui-caption text-foreground-subtle">{text("useLocations")}</span>
        {(["local", "oss", "minio"] as const).map((location) => {
          const ready =
            location === "local"
              ? backup.state?.policy.localEnabled
              : (connection.status?.destinations?.[location]?.configured ??
                (location === "oss" && connection.status?.configured));
          const checked = draft.providers.locations.includes(location);
          return (
            <Label key={location} className="flex items-center gap-2 font-normal">
              <Checkbox
                checked={checked}
                disabled={backup.busy || (!checked && !ready)}
                onCheckedChange={(value) =>
                  update({
                    locations: value
                      ? [...new Set([...draft.providers.locations, location])]
                      : draft.providers.locations.filter((item) => item !== location),
                  })
                }
              />
              {location === "local"
                ? text("local")
                : intl.formatMessage({ id: `settings.gitBackup.provider.${location}` })}
            </Label>
          );
        })}
        <Button size="sm" variant="link" className="ml-auto" onClick={onManage}>
          {text("manageConnections")}
        </Button>
      </div>
      {backup.state?.nextProviderCheckAt ? (
        <p className="text-ui-caption text-foreground-subtle">
          {text("nextCheck")} ·{" "}
          {new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(
            new Date(backup.state.nextProviderCheckAt),
          )}
        </p>
      ) : null}
    </div>
  );
}
