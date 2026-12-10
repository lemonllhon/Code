import { ProviderLogo } from "./ProviderLogo.js";

export function ProviderAccountAvatar({ channelId, name }: { channelId: string; name: string }) {
  return (
    <span
      data-testid="oauth-provider-avatar"
      aria-hidden="true"
      className="flex size-6 shrink-0 items-center justify-center"
    >
      <ProviderLogo channelId={channelId} fallbackName={name} className="size-6" />
    </span>
  );
}
