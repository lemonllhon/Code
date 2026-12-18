import { readAntigravityAccountIssue } from "@lcode/shared";
import type { ProviderAccount } from "@lcode/shared";
import { useState } from "react";
import { Gauge, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { Disclosure } from "@/components/ui/disclosure.js";
import {
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { useProviderAccounts } from "@/features/settings/providers/hooks/useProviderAccounts.js";
import { computeSignInDaysRemaining } from "@/features/settings/providers/hooks/providerQuotaCredits.js";
import { getProviderAccountDependencyError } from "@/features/settings/providers/model/providerAccountErrors.js";
import { ProviderQuotaCard } from "@/features/settings/usage-stats/ProviderQuotaCard.js";
import {
  ProviderAccountCheckinButton,
  ProviderAccountCheckinStatus,
} from "./ProviderAccountCheckinControls.js";

export function ProviderAccountCard({
  account,
  actions,
  providerName,
  checkinSupported,
}: {
  account: ProviderAccount;
  actions: ReturnType<typeof useProviderAccounts>;
  providerName: string;
  checkinSupported: boolean;
}) {
  const { intl, locale } = useLCodeIntl();
  const [showQuota, setShowQuota] = useState(false);
  const message = (key: string) => intl.formatMessage({ id: `settings.oauth.${key}` });
  const busy = actions.busy !== null;
  const statusTone =
    account.status === "ready" ? "success" : account.status === "error" ? "warning" : "brand";
  const signInDaysLeft =
    account.authorizationStatus === "expired"
      ? null
      : computeSignInDaysRemaining(account.signInExpiresAt);
  return (
    <article
      data-oauth-account={account.connectionId}
      data-testid={`oauth-account-${account.connectionId}`}
      className="min-w-0 overflow-hidden rounded-xl border border-border/85 bg-card"
    >
      <div className="space-y-3 p-4">
        <div className="flex min-w-0 items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="break-words text-ui-base font-semibold text-foreground">
                {account.displayName}
              </div>
              <SettingsStatusBadge tone={statusTone} showDot shape="pill">
                {message(`status.${account.status}`)}
              </SettingsStatusBadge>
              <SettingsStatusBadge tone="neutral" shape="pill" className="tabular-nums">
                {intl.formatMessage(
                  { id: "settings.oauth.modelCount" },
                  { count: account.models.length },
                )}
              </SettingsStatusBadge>
            </div>
            {account.authorizationStatus ? (
              <p className="text-ui-sm text-foreground-subtle">
                {message(`authorization.${account.authorizationStatus}`)}
              </p>
            ) : null}
          </div>
          <Switch
            checked={account.enabled}
            disabled={busy}
            aria-label={intl.formatMessage(
              { id: "settings.oauth.enableAccount" },
              { name: account.displayName },
            )}
            onCheckedChange={(enabled) =>
              void actions.setAccountEnabled(account.connectionId, enabled)
            }
          />
        </div>
        {signInDaysLeft !== null ? (
          <SettingsNotice tone="warning" surface="inset" data-testid="oauth-signin-expiring-notice">
            {signInDaysLeft <= 0
              ? message("signInExpired")
              : intl.formatMessage(
                  { id: "settings.oauth.signInExpiringSoon" },
                  { days: signInDaysLeft },
                )}
          </SettingsNotice>
        ) : null}
        {account.error ? (
          <SettingsNotice tone="destructive" surface="inset" role="alert">
            {message(
              readAntigravityAccountIssue(account.channelId, account.error) ??
                getProviderAccountDependencyError(account.error) ??
                "modelCatalogError",
            )}
          </SettingsNotice>
        ) : null}
        {account.models.length ? (
          <div className="rounded-lg border border-border/75 bg-surface/35 px-3 py-2">
            <Disclosure
              label={
                <span className="flex min-w-0 items-center justify-between gap-2 text-ui-sm font-medium text-foreground">
                  <span>{message("models")}</span>
                  <span className="shrink-0 tabular-nums text-ui-xs text-foreground-subtle">
                    {account.models.length}
                  </span>
                </span>
              }
            >
              <ul className="mt-2 max-h-60 divide-y divide-border/50 overflow-y-auto overscroll-contain border-t border-border/60 pt-1">
                {account.models.map((model) => (
                  <li
                    key={`${model.protocol}:${model.id}`}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-1.5 text-ui-sm"
                  >
                    <span className="min-w-0 break-all font-mono text-ui-xs text-foreground">
                      {model.name || model.id}
                    </span>
                    {model.contextWindow ? (
                      <span className="font-mono text-ui-xs tabular-nums text-foreground-subtle">
                        {intl.formatMessage(
                          { id: "settings.oauth.contextCapacity" },
                          { count: model.contextWindow.toLocaleString(locale) },
                        )}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Disclosure>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-surface/30 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={showQuota}
            onClick={() => setShowQuota((value) => !value)}
          >
            <Gauge className="size-3.5" aria-hidden="true" />
            {message("viewQuota")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void actions.refreshModels(account.connectionId)}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {message("refreshModels")}
          </Button>
          {checkinSupported ? (
            <ProviderAccountCheckinButton account={account} actions={actions} />
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={() => void actions.removeAccount(account.connectionId)}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          {message("removeAccount")}
        </Button>
      </div>
      <ProviderAccountCheckinStatus account={account} />
      {showQuota ? (
        <div className="border-t border-border/70 bg-surface/20 p-4">
          <ProviderQuotaCard
            account={account}
            providerName={providerName}
            revision={actions.view?.revision ?? 0}
            refreshEpoch={0}
          />
        </div>
      ) : null}
    </article>
  );
}
