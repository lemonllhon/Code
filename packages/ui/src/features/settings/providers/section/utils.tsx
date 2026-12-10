import type { ReactNode } from "react";
import { PackageIcon } from "lucide-react";
import { ProviderLogo } from "./ProviderLogo.js";
import { type ModelProviderNavItem } from "./constants.js";

export function createCustomProviderNodeKey(id: string): string {
  return `custom:${id}`;
}

export function renderModelProviderNavIcon(item: ModelProviderNavItem): ReactNode {
  if ("provider" in item && item.provider) {
    const { logo, access } = item.provider.config;
    return (
      <ProviderLogo
        logo={logo}
        channelId={access?.type === "oauth-account" ? access.channelId : undefined}
        className="size-4"
      />
    );
  }
  return <PackageIcon className="size-4 shrink-0" />;
}
