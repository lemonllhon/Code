import { FolderInput, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { SettingsEmptyState } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useProviderAccounts } from "@/features/settings/providers/hooks/useProviderAccounts.js";
import { getProviderAccountDependencyError } from "@/features/settings/providers/model/providerAccountErrors.js";
import { ProviderAuthorizationForm } from "./ProviderAuthorizationForm.js";
import { ProviderAccountCard } from "./ProviderAccountCard.js";
import { OAuthPluginCard } from "./OAuthPluginCard.js";
import { ProviderAccountAvatar } from "./ProviderAccountAvatar.js";
import { providerPickerCardClassName } from "./providerPickerCard.js";
import { ProviderAccountCheckinHeader } from "./ProviderAccountCheckinControls.js";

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
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <h3 className="text-ui-base font-medium text-foreground">{message("accounts")}</h3>
              <span className="inline-flex items-center rounded-full border border-border bg-surface/60 px-2 py-0.5 text-ui-xs font-medium tabular-nums text-foreground-subtle">
                {visibleAccounts.length}
              </span>
            </div>
            {channel?.checkinSupported ? (
              <ProviderAccountCheckinHeader
                channelId={channelId}
                accounts={visibleAccounts}
                actions={accounts}
              />
            ) : null}
          </div>
          <div className="space-y-3">
            {visibleAccounts.map((account) => (
              <ProviderAccountCard
                key={account.connectionId}
                account={account}
                actions={accounts}
                providerName={channel?.name ?? channelId}
                checkinSupported={channel?.checkinSupported ?? false}
              />
            ))}
          </div>
        </section>
      ) : accounts.view ? (
        <SettingsEmptyState icon={<KeyRound />} title={message("emptyAccounts")} />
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
