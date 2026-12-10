import type { BackupSettingsController } from "@/features/settings/backup/hooks/useBackupSettings.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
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
    <section className="min-w-0 space-y-3" data-testid="backup-management">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-ui-caption text-foreground-subtle">
          {text("managementNote")}
        </p>
        {controller.separateHost ? (
          <Select value={host} onValueChange={onHostChange}>
            <SelectTrigger aria-label={text("host")}>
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
        <Card size="sm">
          <CardContent className="space-y-3">
            <Tabs
              value={connection.provider}
              onValueChange={(value) => {
                if (!busy && (value === "oss" || value === "minio"))
                  connection.selectProvider(value);
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-ui-base font-medium">{text("connections")}</h3>
                <TabsList aria-label={text("connections")}>
                  {(["oss", "minio"] as const).map((provider) => (
                    <TabsTrigger key={provider} value={provider} disabled={busy}>
                      {intl.formatMessage({ id: `settings.gitBackup.provider.${provider}` })}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
            </Tabs>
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
              <p
                role={connection.testResult.ok ? "status" : "alert"}
                className={`break-words text-ui-caption ${connection.testResult.ok ? "text-success" : "text-destructive"}`}
              >
                {intl.formatMessage(
                  {
                    id: connection.testResult.ok
                      ? "settings.gitBackup.ossConfig.testSuccess"
                      : "settings.gitBackup.ossConfig.testFailed",
                  },
                  { error: connection.testResult.error ?? "" },
                )}
              </p>
            ) : null}
            {connection.dirty ? (
              <p className="text-ui-caption text-warning">
                {intl.formatMessage({ id: "settings.gitBackup.unsaved" })}
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
      <BackupSharedControls
        key={remote ? "git" : "local"}
        backup={shared}
        onSaved={controller.gitConnection.refresh}
      />
    </section>
  );
}
