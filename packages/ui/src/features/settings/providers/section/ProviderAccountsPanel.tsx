import { readAntigravityAccountIssue } from "@lcode/shared";
import type { ProviderAccount } from "@lcode/shared";
import { useState } from "react";
import { FolderInput } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { Disclosure } from "@/components/ui/disclosure.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useProviderAccounts } from "@/features/settings/providers/hooks/useProviderAccounts.js";
import { getProviderAccountDependencyError } from "@/features/settings/providers/model/providerAccountErrors.js";
import { ProviderAuthorizationForm } from "./ProviderAuthorizationForm.js";
import { ProviderQuotaCard } from "@/features/settings/usage-stats/ProviderQuotaCard.js";
import { OAuthPluginCard } from "./OAuthPluginCard.js";
import { ProviderAccountAvatar } from "./ProviderAccountAvatar.js";
import { providerPickerCardClassName } from "./providerPickerCard.js";
import {
  ProviderAccountCheckinHeader,
  ProviderAccountCheckinButton,
  ProviderAccountCheckinStatus,
} from "./ProviderAccountCheckinControls.js";

const channelDescriptions: Readonly<Record<string, string>> = {
  gemini: "geminiChannel",
  "antigravity-cli": "antigravityCliChannel",
};

/** 渠道卡只打开管理窗，不把授权表单追加到长列表底部。 */
export function ProviderAccountsPanel({
  onManageChannel,
}: {
  onManageChannel: (channelId: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const accounts = useProviderAccounts();
  const message = (key: string) => intl.formatMessage({ id: `settings.oauth.${key}` });

  if (!accounts.available)
    return (
      <p role="status" className="text-ui-base text-foreground-subtle">
        {message("unavailable")}
      </p>
    );
  return (
    <div className="min-w-0 space-y-5" data-testid="provider-accounts-panel">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-72 text-ui-base text-foreground-subtle">
          {message("description")}
        </p>
        {accounts.canManagePlugins ? (
          <Button
            type="button"
            variant="outline"
            disabled={accounts.busy !== null}
            onClick={() => void accounts.importPlugin()}
          >
            <FolderInput aria-hidden="true" />
            {message(accounts.busy === "plugin-import" ? "plugin.importing" : "plugin.import")}
          </Button>
        ) : null}
      </div>
      {accounts.pluginError ? (
        <p role="alert" className="text-ui-base text-destructive">
          {message(`plugin.${accounts.pluginError}`)}
        </p>
      ) : null}
      <ProviderAccountsStatus accounts={accounts} />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label={message("channels")}>
        {accounts.view?.channels
          .toSorted((a, b) => Number(Boolean(b.pluginVersion)) - Number(Boolean(a.pluginVersion)))
          .map((item) => {
            const count = accounts.view!.accounts.filter(
              (account) => account.channelId === item.id,
            ).length;
            if (item.pluginVersion)
              return (
                <OAuthPluginCard
                  key={item.id}
                  channel={item}
                  count={count}
                  accounts={accounts}
                  onManageChannel={onManageChannel}
                />
              );
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`oauth-channel-${item.id}`}
                aria-haspopup="dialog"
                className={providerPickerCardClassName}
                onClick={() => onManageChannel(item.id)}
              >
                <ProviderAccountAvatar channelId={item.id} name={item.name} />
                <span className="min-w-0 flex-1 break-words">
                  <span className="block font-medium">{item.name}</span>
                  {channelDescriptions[item.id] ? (
                    <span className="mt-1 block text-ui-sm text-foreground-subtle">
                      {message(channelDescriptions[item.id]!)}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 text-ui-sm text-foreground-subtle">
                  {intl.formatMessage({ id: "settings.oauth.accountCount" }, { count })}
                </span>
              </button>
            );
          })}
      </div>
    </div>
  );
}

export function ProviderLoginAuthorization({
  channelId,
  accounts,
}: {
  channelId: string;
  accounts: ReturnType<typeof useProviderAccounts>;
}) {
  const { intl } = useLCodeIntl();
  const message = (key: string) => intl.formatMessage({ id: `settings.oauth.${key}` });
  const channel = accounts.view?.channels.find((item) => item.id === channelId);
  return (
    <div className="min-w-0 space-y-5" data-testid="provider-login-authorization">
      <ProviderAccountsStatus accounts={accounts} />
      {channel ? (
        <section className="space-y-3" aria-label={channel.name}>
          {channel.error ? (
            <p
              role={getProviderAccountDependencyError(channel.error) ? "status" : "alert"}
              className={`break-words text-ui-base ${getProviderAccountDependencyError(channel.error) ? "text-foreground-subtle" : "text-destructive"}`}
            >
              {message(getProviderAccountDependencyError(channel.error) ?? "channelUnavailable")}
            </p>
          ) : null}
          <ProviderAuthorizationForm key={channel.id} channel={channel} accounts={accounts} />
        </section>
      ) : null}
    </div>
  );
}

export function ProviderAccountManager({
  channelId,
  accounts,
}: {
  channelId: string;
  accounts: ReturnType<typeof useProviderAccounts>;
}) {
  const { intl } = useLCodeIntl();
  const message = (key: string) => intl.formatMessage({ id: `settings.oauth.${key}` });
  const channel = accounts.view?.channels.find((item) => item.id === channelId);
  const visibleAccounts =
    accounts.view?.accounts.filter((account) => account.channelId === channelId) ?? [];
  return (
    <div className="min-w-0 space-y-5" data-testid="provider-account-manager">
      <ProviderAccountsStatus accounts={accounts} />
      {visibleAccounts.length > 0 ? (
        <section className="space-y-3" aria-label={message("accounts")}>
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-ui-base font-medium">
              {message("accounts")} · {visibleAccounts.length}
            </h3>
            {channel?.checkinSupported ? (
              <ProviderAccountCheckinHeader
                channelId={channelId}
                accounts={visibleAccounts}
                actions={accounts}
              />
            ) : null}
          </div>
          {visibleAccounts.map((account) => (
            <ProviderAccountCard
              key={account.connectionId}
              account={account}
              actions={accounts}
              providerName={channel?.name ?? channelId}
              checkinSupported={channel?.checkinSupported ?? false}
            />
          ))}
        </section>
      ) : accounts.view ? (
        <p className="text-ui-base text-foreground-subtle">{message("emptyAccounts")}</p>
      ) : null}
    </div>
  );
}

function ProviderAccountsStatus({
  accounts,
}: {
  accounts: ReturnType<typeof useProviderAccounts>;
}) {
  const { intl } = useLCodeIntl();
  const message = (key: string) => intl.formatMessage({ id: `settings.oauth.${key}` });
  return (
    <>
      {!accounts.available ? (
        <p role="status" className="text-ui-base text-foreground-subtle">
          {message("unavailable")}
        </p>
      ) : null}
      {accounts.error ? (
        <div
          role={getProviderAccountDependencyError(accounts.error) ? "status" : "alert"}
          data-testid={
            getProviderAccountDependencyError(accounts.error)
              ? "oauth-accounts-dependency"
              : "oauth-accounts-error"
          }
          className={`flex flex-wrap items-center gap-2 text-ui-base ${getProviderAccountDependencyError(accounts.error) ? "text-foreground-subtle" : "text-destructive"}`}
        >
          <span>
            {message(
              accounts.error === "load"
                ? "loadError"
                : accounts.error === "action"
                  ? "actionError"
                  : accounts.error,
            )}
          </span>
          {!getProviderAccountDependencyError(accounts.error) ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void accounts.refresh()}
            >
              {message("retry")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {accounts.loading && !accounts.view ? (
        <p role="status" className="text-ui-base">
          {message("loading")}
        </p>
      ) : null}
    </>
  );
}

function ProviderAccountCard({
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
  return (
    <article
      data-oauth-account={account.connectionId}
      data-testid={`oauth-account-${account.connectionId}`}
      className="min-w-0 space-y-3 rounded-lg border border-border bg-surface p-4"
    >
      <div className="flex min-w-0 items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="break-words text-ui-base font-medium">{account.displayName}</div>
          {account.authorizationStatus ? (
            <p className="mt-1 text-ui-sm text-foreground-subtle">
              {message(`authorization.${account.authorizationStatus}`)}
            </p>
          ) : null}
          <p className="mt-1 text-ui-sm text-foreground-subtle">
            {message(`status.${account.status}`)} ·{" "}
            {intl.formatMessage(
              { id: "settings.oauth.modelCount" },
              { count: account.models.length },
            )}
          </p>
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
      {account.error ? (
        <p role="alert" className="break-words text-ui-base text-destructive">
          {message(
            readAntigravityAccountIssue(account.channelId, account.error) ??
              getProviderAccountDependencyError(account.error) ??
              "modelCatalogError",
          )}
        </p>
      ) : null}
      {account.models.length ? (
        <Disclosure
          label={
            <span className="flex min-w-0 items-center justify-between gap-2">
              <span>{message("models")}</span>
              <span className="shrink-0 tabular-nums text-foreground-subtle">
                {account.models.length}
              </span>
            </span>
          }
        >
          <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto overscroll-contain px-2">
            {account.models.map((model) => (
              <li
                key={`${model.protocol}:${model.id}`}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"
              >
                <span className="min-w-0 break-all">{model.name || model.id}</span>
                {model.contextWindow ? (
                  <span className="text-ui-sm text-foreground-subtle">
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
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={showQuota}
          onClick={() => setShowQuota((value) => !value)}
        >
          {message("viewQuota")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void actions.refreshModels(account.connectionId)}
        >
          {message("refreshModels")}
        </Button>
        {checkinSupported ? (
          <ProviderAccountCheckinButton account={account} actions={actions} />
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={() => void actions.removeAccount(account.connectionId)}
        >
          {message("removeAccount")}
        </Button>
      </div>
      <ProviderAccountCheckinStatus account={account} />
      {showQuota ? (
        <ProviderQuotaCard
          account={account}
          providerName={providerName}
          revision={actions.view?.revision ?? 0}
          refreshEpoch={0}
        />
      ) : null}
    </article>
  );
}
