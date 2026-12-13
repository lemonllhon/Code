import type { GitManagementDetection } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { GitSshKeyList } from "./GitSshKeyList.js";

export function GitDetectedAccountsPanel({
  detection,
  detecting,
  onDetect,
}: {
  detection: GitManagementDetection | null;
  detecting: boolean;
  onDetect: () => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.gitManagement.${key}` });

  return (
    <section className="space-y-3 rounded-xl border border-card-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ui-base font-medium text-foreground">{t("detectedAccounts")}</h3>
        <Button size="sm" variant="outline" disabled={detecting} onClick={onDetect}>
          {t("detectAccounts")}
        </Button>
      </div>
      <p className="text-ui-sm text-foreground-subtle">{t("detectionHint")}</p>
      {detection ? (
        <>
          <p className="break-all font-mono text-ui-sm text-foreground-subtle">
            {detection.sshDirectory}
          </p>
          <GitSshKeyList paths={detection.privateKeyPaths} keys={detection.sshKeys} />
          {detection.systemCredentialSources.map((source) => (
            <p
              key={source.source}
              className="text-ui-sm text-foreground-subtle"
              data-testid="git-system-credential-source"
            >
              {t(`source.${source.source}`)} · {t(`sourceStatus.${source.status}`)} ·{" "}
              {source.accountCount}
            </p>
          ))}
          {detection.warnings.length ? (
            <SettingsNotice tone="warning" surface="inset">
              {t("detectionPartial")}
            </SettingsNotice>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
