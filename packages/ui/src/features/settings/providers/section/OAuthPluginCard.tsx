import { Trash2 } from "lucide-react";
import type { ProviderAccountChannel } from "@lcode/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog.js";
import { Button } from "@/components/ui/button.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import type { useProviderAccounts } from "@/features/settings/providers/hooks/useProviderAccounts.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { ProviderAccountAvatar } from "./ProviderAccountAvatar.js";
import { providerPickerCardClassName } from "./providerPickerCard.js";

export function OAuthPluginCard({
  channel,
  count,
  accounts,
  onManageChannel,
}: {
  channel: ProviderAccountChannel;
  count: number;
  accounts: ReturnType<typeof useProviderAccounts>;
  onManageChannel: (channelId: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const m = (key: string) =>
    intl.formatMessage(
      { id: `settings.oauth.plugin.${key}` },
      { name: channel.name, version: channel.pluginVersion ?? "", count },
    );
  return (
    <div className="relative flex min-w-0">
      <button
        type="button"
        data-testid={`oauth-channel-${channel.id}`}
        aria-haspopup="dialog"
        className={`${providerPickerCardClassName} w-full ${accounts.canManagePlugins ? "pr-12" : ""}`}
        disabled={accounts.busy === "plugin-remove"}
        onClick={() => onManageChannel(channel.id)}
      >
        <ProviderAccountAvatar channelId={channel.id} name={channel.name} />
        <span className="min-w-0 flex-1 break-words">
          <span className="flex flex-wrap items-center gap-1.5 font-medium">
            <span>{channel.name}</span>
            {channel.risk ? (
              <SettingsStatusBadge tone="warning" shape="pill">
                {m("riskBadge")}
              </SettingsStatusBadge>
            ) : null}
          </span>
          <span className="mt-1 block text-ui-sm text-foreground-subtle">
            {m("installed")} ·{" "}
            {intl.formatMessage({ id: "settings.oauth.accountCount" }, { count })}
          </span>
        </span>
      </button>
      {accounts.canManagePlugins ? (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-md"
              className="absolute top-1/2 right-2 -translate-y-1/2 text-foreground-subtle hover:text-destructive"
              disabled={accounts.busy !== null}
              aria-label={m("remove")}
              title={m("remove")}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="break-words">{m("title")}</AlertDialogTitle>
              <AlertDialogDescription>{m("description")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{intl.formatMessage({ id: "common.cancel" })}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={accounts.busy !== null}
                onClick={() => void accounts.removePlugin(channel.id)}
              >
                {intl.formatMessage({ id: "common.delete" })}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  );
}
