import { Cloud } from "lucide-react";
import type { BackupSettingsController } from "@/features/settings/backup/hooks/useBackupSettings.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import {
  SettingsNotice,
  SettingsSurfaceCard,
} from "@/features/settings/shell/SettingsPrimitives.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { GitBackupDestinationFields } from "@/features/settings/backup/git-backup/GitBackupDestinationFields.js";
import { BackupConnectionFeedback } from "./BackupFeedback.js";
import { BackupSharedControls } from "./BackupSharedControls.js";

export function BackupManagement({
  controller,
  host,
  onHostChange,
}: {
  controller: BackupSettingsController;
  host: string;
  onHostChange: (host: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `settings.backup.${id}` });
  const remote = controller.separateHost && host === "git";
  const connection = remote ? controller.gitConnection : controller.localConnection;
  const shared = remote ? controller.gitShared : controller.providers;
  const busy = Boolean(connection.operation) || shared.busy;
  return (
    <section className="min-w-0 space-y-5" data-testid="backup-management">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-ui-sm leading-5 text-foreground-subtle">
          {text("managementNote")}
        </p>
        {controller.separateHost ? (
          <Select value={host} onValueChange={onHostChange}>
            <SelectTrigger size="lg" aria-label={text("host")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="local">{text("localHost")}</SelectItem>
              <SelectItem value="git">{text("gitHost")}</SelectItem>
            </SelectContent>
          </Select>
        ) : null}
      </div>
      <BackupConnectionFeedback backup={connection} />
      {connection.config && connection.draft ? (
        <SettingsSurfaceCard
          icon={<Cloud />}
          title={text("connections")}
          action={
            <Tabs
              value={connection.provider}
              onValueChange={(value) => {
                if (!busy && (value === "oss" || value === "minio"))
                  connection.selectProvider(value);
              }}
            >
              <TabsList
                aria-label={text("connections")}
                className="inline-flex h-auto min-h-7 items-center gap-0.5 rounded-lg border border-border bg-surface p-0.5"
              >
                {(["oss", "minio"] as const).map((provider) => (
                  <TabsTrigger
                    key={provider}
                    value={provider}
                    disabled={busy}
                    className="min-h-6 flex-none rounded-md border border-transparent bg-transparent px-2.5 py-0.5 text-ui-sm font-medium text-foreground-subtle data-active:border-border/70 data-active:bg-selected data-active:text-foreground data-active:shadow-none"
                  >
                    {intl.formatMessage({ id: `settings.gitBackup.provider.${provider}` })}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          }
          contentClassName="space-y-3"
        >
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void connection.save();
            }}
          >
            <GitBackupDestinationFields
              backup={connection}
              busy={busy}
              actions={
                <>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy}
                    data-testid="backup-connection-save"
                  >
                    {intl.formatMessage({ id: "settings.gitBackup.save" })}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void connection.testConnection()}
                  >
                    {intl.formatMessage(
                      { id: "settings.gitBackup.testProvider" },
                      {
                        provider: intl.formatMessage({
                          id: `settings.gitBackup.provider.${connection.provider}`,
                        }),
                      },
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy || !connection.dirty}
                    onClick={connection.resetDraft}
                  >
                    {intl.formatMessage({ id: "settings.gitBackup.reset" })}
                  </Button>
                </>
              }
            />
          </form>
          {connection.testResult ? (
            <SettingsNotice
              tone={connection.testResult.ok ? "success" : "destructive"}
              surface="inset"
              role={connection.testResult.ok ? "status" : "alert"}
            >
              {intl.formatMessage(
                {
                  id: connection.testResult.ok
                    ? "settings.gitBackup.ossConfig.testSuccess"
                    : "settings.gitBackup.ossConfig.testFailed",
                },
                { error: connection.testResult.error ?? "" },
              )}
            </SettingsNotice>
          ) : null}
          {connection.dirty ? (
            <SettingsNotice tone="warning" surface="inset">
              {intl.formatMessage({ id: "settings.gitBackup.unsaved" })}
            </SettingsNotice>
          ) : null}
        </SettingsSurfaceCard>
      ) : null}
      <BackupSharedControls
        key={remote ? "git" : "local"}
        backup={shared}
        onSaved={controller.gitConnection.refresh}
      />
    </section>
  );
}
