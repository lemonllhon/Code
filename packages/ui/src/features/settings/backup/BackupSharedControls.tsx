import { useId, useState } from "react";
import { KeyRound, SlidersHorizontal } from "lucide-react";
import type { useAutomaticBackup } from "@/features/settings/backup/hooks/useAutomaticBackup.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { NumberInput } from "@/components/controls/NumberInput.js";
import { Input } from "@/components/ui/input.js";
import { Label } from "@/components/ui/label.js";
import { Switch } from "@/components/ui/switch.js";
import { SettingsSurfaceCard } from "@/features/settings/shell/SettingsPrimitives.js";
import { BackupLifecycleFeedback } from "./BackupFeedback.js";
import { BackupFileImportButton } from "./BackupFileImportButton.js";

export function BackupSharedControls({
  backup,
  onSaved,
}: {
  backup: ReturnType<typeof useAutomaticBackup>;
  onSaved: () => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const id = useId();
  const [password, setPassword] = useState("");
  const text = (key: string) => intl.formatMessage({ id: `settings.backup.${key}` });
  const draft = backup.draft;
  const update = (patch: Partial<NonNullable<typeof draft>>) => {
    if (draft) backup.setDraft({ ...draft, ...patch });
  };
  return (
    <>
      <BackupLifecycleFeedback backup={backup} />
      {draft ? (
        <SettingsSurfaceCard
          icon={<SlidersHorizontal />}
          title={text("sharedSettings")}
          action={
            <>
              <Button
                size="sm"
                disabled={backup.busy}
                onClick={() => void backup.save(draft, "shared").then(onSaved)}
              >
                {text("saveShared")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={backup.busy}
                onClick={() => void backup.resetPolicy("shared")}
              >
                {text("reloadPolicy")}
              </Button>
            </>
          }
          footer={text("retentionNote")}
          contentClassName="space-y-3"
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Label htmlFor={`${id}-local`} className="flex items-center gap-2 font-normal">
              <Switch
                id={`${id}-local`}
                checked={draft.localEnabled}
                disabled={backup.busy}
                onCheckedChange={(localEnabled) => update({ localEnabled })}
              />
              {text("localEnabled")}
            </Label>
            <div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
              <Label
                htmlFor={`${id}-directory`}
                className="shrink-0 text-ui-sm text-foreground-subtle"
              >
                {text("localDirectory")}
              </Label>
              <Input
                id={`${id}-directory`}
                className="min-w-0 flex-1 font-mono"
                value={draft.localDirectory ?? ""}
                placeholder={text("defaultDirectory")}
                disabled={backup.busy}
                onChange={(event) => update({ localDirectory: event.target.value || null })}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="text-ui-sm text-foreground-subtle">{text("retention")}</span>
            {(["local", "oss", "minio"] as const).map((location) => (
              <div key={location} className="flex items-center gap-2">
                <Label htmlFor={`${id}-${location}`} className="text-ui-sm font-normal">
                  {location === "local" ? text("local") : location === "oss" ? "OSS" : "MinIO"}
                </Label>
                <NumberInput
                  id={`${id}-${location}`}
                  min={0}
                  max={100}
                  className="w-20"
                  value={draft.retention[location] ?? 0}
                  disabled={backup.busy}
                  onChange={(event) =>
                    update({
                      retention: {
                        ...draft.retention,
                        [location]: Number(event.target.value) || null,
                      },
                    })
                  }
                />
              </div>
            ))}
          </div>
          <div className="space-y-2 border-t border-border/50 pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-ui-sm text-foreground-subtle">{text("proxyLabel")}</span>
              {(["default", "direct", "custom"] as const).map((mode) => {
                const active = (draft.proxy?.mode ?? "default") === mode;
                const labelKey =
                  mode === "default"
                    ? "proxyDefault"
                    : mode === "direct"
                      ? "proxyDirect"
                      : "proxyCustom";
                return (
                  <Button
                    key={mode}
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "outline"}
                    disabled={backup.busy}
                    onClick={() =>
                      update({
                        proxy:
                          mode === "custom"
                            ? { mode, httpProxy: draft.proxy?.httpProxy ?? "" }
                            : { mode },
                      })
                    }
                  >
                    {text(labelKey)}
                  </Button>
                );
              })}
            </div>
            {(draft.proxy?.mode ?? "default") === "custom" ? (
              <Input
                id={`${id}-proxy-url`}
                className="font-mono"
                value={draft.proxy?.httpProxy ?? ""}
                placeholder={text("proxyUrlPlaceholder")}
                disabled={backup.busy}
                onChange={(event) =>
                  update({
                    proxy: { mode: "custom", httpProxy: event.target.value },
                  })
                }
              />
            ) : null}
            <p className="text-ui-xs text-foreground-subtle">{text("proxyHint")}</p>
          </div>
        </SettingsSurfaceCard>
      ) : null}
      <SettingsSurfaceCard
        icon={<KeyRound />}
        title={text("recoveryKit")}
        description={text("recoveryKitNote")}
        contentClassName="space-y-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="password"
            autoComplete="new-password"
            className="min-w-0 flex-1 basis-56"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-label={text("password")}
            placeholder={text("password")}
            disabled={backup.busy || !backup.state}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={backup.busy || !backup.state || password.length < 8}
            onClick={() => void backup.exportKit(password)}
          >
            {text("exportKit")}
          </Button>
          <BackupFileImportButton
            label={text("importKit")}
            accept=".json,.pem"
            disabled={backup.busy || !backup.state}
            onFile={(file) => void backup.importKit(file, password)}
          />
        </div>
      </SettingsSurfaceCard>
    </>
  );
}
