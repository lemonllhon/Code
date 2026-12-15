import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import type { useLspSettings } from "@/shared/hooks/useLspSettings.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

type Settings = ReturnType<typeof useLspSettings>;

export function LspDependencySettings({ settings }: { settings: Settings }) {
  const { intl } = useLCodeIntl();
  const confirm = useConfirmDialog();
  const {
    pending,
    snapshot,
    supportsAutoFetch,
    dependencyStatus,
    setAutoFetch,
    retryDependencies,
  } = settings;
  const message = (key: string) => intl.formatMessage({ id: `settings.lsp.${key}` });
  const failed = dependencyStatus === "failed";
  const mavenMissing =
    snapshot?.mavenDependenciesMissing === true &&
    dependencyStatus !== "checking" &&
    dependencyStatus !== "fetching" &&
    dependencyStatus !== "ready";
  const promptEnableAutoFetch = () =>
    setAutoFetch(true, () =>
      confirm({
        title: message("autoFetchTitle"),
        description: message("autoFetchWarning"),
        confirmLabel: message("enableAutoFetch"),
        showKeyboardHints: false,
      }),
    );
  return (
    <SettingsRow
      label={message("autoFetchDependencies")}
      description={message(supportsAutoFetch ? "autoFetchScope" : "autoFetchUnsupported")}
      control={
        <Switch
          aria-label={message("autoFetchDependencies")}
          checked={snapshot?.autoFetchDependencies === true}
          disabled={pending || !supportsAutoFetch}
          onCheckedChange={(value) =>
            value ? promptEnableAutoFetch() : setAutoFetch(false, async () => true)
          }
        />
      }
      detail={
        dependencyStatus ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm">
            <p
              role={failed ? "alert" : "status"}
              className={failed ? "text-destructive" : "text-foreground-subtle"}
            >
              {message("workspace")} · {message(`dependencies.${dependencyStatus}`)}
            </p>
            {failed ? (
              <Button variant="outline" size="sm" disabled={pending} onClick={retryDependencies}>
                <RotateCw className="size-3.5" aria-hidden="true" />
                {message("retryDependencies")}
              </Button>
            ) : null}
          </div>
        ) : mavenMissing ? (
          <div
            data-testid="lsp-runtime-maven-missing"
            className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm"
          >
            <p role="status" className="min-w-0 flex-1 break-all text-warning">
              {message(
                snapshot?.autoFetchDependencies
                  ? "mavenDependenciesMissingWhenAutoFetchOn"
                  : "mavenDependenciesMissing",
              )}
              {snapshot?.mavenStatus?.localRepository
                ? ` · ${intl.formatMessage({ id: "settings.lsp.mavenRepoLabel" }, { repo: snapshot.mavenStatus.localRepository })}`
                : ""}
              {snapshot?.mavenStatus?.missingExamples?.length
                ? ` · ${intl.formatMessage(
                    { id: "settings.lsp.mavenMissingSummary" },
                    {
                      count: snapshot.mavenStatus.missingCount,
                      examples: snapshot.mavenStatus.missingExamples.join(", "),
                    },
                  )}`
                : ""}
            </p>
            {!snapshot?.autoFetchDependencies && supportsAutoFetch ? (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                className="max-w-full whitespace-normal"
                onClick={promptEnableAutoFetch}
              >
                {message("enableMavenAutoFetch")}
              </Button>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}
