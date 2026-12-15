import type { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { RemoteControlClientKind } from "./remoteControlBridge.js";

/** 将协议 clientKind 映射为本地化客户端徽标文案（未知返回 null）。 */
export function formatRemoteClientKindLabel(
  clientKind: RemoteControlClientKind | undefined,
  intl: ReturnType<typeof useLCodeIntl>["intl"],
): string | null {
  if (!clientKind || clientKind === "unknown") return null;
  const id =
    clientKind === "llink"
      ? "settings.remoteControl.devices.clientKind.llink"
      : clientKind === "mobile-browser"
        ? "settings.remoteControl.devices.clientKind.mobileBrowser"
        : "settings.remoteControl.devices.clientKind.desktopBrowser";
  return intl.formatMessage({ id });
}
