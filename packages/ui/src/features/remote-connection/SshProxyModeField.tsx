import { useId } from "react";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import type { SshProxySelection } from "@/features/remote-connection/hooks/useRemoteConnectionForm.js";
import { useSshProxyProfiles } from "@/features/remote-connection/hooks/useSshProxyProfiles.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Label } from "@/components/ui/label.js";

export function SshProxyModeField({
  value,
  onChange,
}: {
  value: SshProxySelection;
  onChange: (value: SshProxySelection) => void;
}) {
  const id = useId();
  const { supportsSshCloudflareAccess } = usePlatform();
  const showAccessHint = supportsSshCloudflareAccess && value.kind === "cloudflare";
  const { intl } = useLCodeIntl();
  const { status, profiles, reload } = useSshProxyProfiles();
  const message = (key: string) => intl.formatMessage({ id: `ssh.proxy.${key}` });
  const missing =
    status === "ready" &&
    value.kind === "profile" &&
    !profiles.some((profile) => profile.id === value.profileId);
  const selectedValue = value.kind === "profile" ? `profile:${value.profileId}` : value.kind;
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={id} className="block text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "ssh.proxyMode" })}
      </Label>
      <Select
        value={selectedValue}
        onValueChange={(next) =>
          onChange(
            next.startsWith("profile:")
              ? { kind: "profile", profileId: next.slice("profile:".length) }
              : { kind: next === "default" || next === "cloudflare" ? next : "direct" },
          )
        }
      >
        <SelectTrigger
          id={id}
          data-testid="ssh-proxy-mode"
          className="w-full min-w-0"
          aria-invalid={missing || undefined}
          aria-describedby={showAccessHint ? `${id}-access` : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          <SelectItem value="direct">{message("direct")}</SelectItem>
          {supportsSshCloudflareAccess ? (
            <SelectItem value="cloudflare">{message("cloudflare")}</SelectItem>
          ) : null}
          <SelectItem value="default">{message("default")}</SelectItem>
          {profiles.map((profile) => (
            <SelectItem key={profile.id} value={`profile:${profile.id}`}>
              {profile.name} · {profile.address}
            </SelectItem>
          ))}
          {value.kind === "profile" &&
          !profiles.some((profile) => profile.id === value.profileId) ? (
            <SelectItem value={selectedValue} disabled>
              {message("unavailable")}
            </SelectItem>
          ) : null}
        </SelectContent>
      </Select>
      {showAccessHint ? (
        <p id={`${id}-access`} role="status" className="text-ui-sm text-foreground-subtle">
          {message("cloudflareHint")}
        </p>
      ) : null}
      {status === "loading" ? (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {message("loading")}
        </p>
      ) : null}
      {status === "error" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-ui-sm text-destructive">
            {message("loadError")}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={reload}>
            {message("retry")}
          </Button>
        </div>
      ) : null}
      {missing ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {message("missing")}
        </p>
      ) : null}
    </div>
  );
}
