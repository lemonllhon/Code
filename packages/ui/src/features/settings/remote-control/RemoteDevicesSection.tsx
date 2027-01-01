import { useRef, useState } from "react";
import { Boxes, FolderOpen, LoaderCircle, Pencil, Plus, Server, Terminal } from "lucide-react";
import type { RemoteDevice } from "@/features/settings/remote-control/model/remoteDevices.js";
import type { RemoteDeviceManagement } from "@/features/settings/remote-control/hooks/useRemoteDeviceManagement.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  buildWorkspaceSessionKey,
  formatRemoteWorkspaceHeaderHostLabel,
  formatRemoteWorkspaceTargetSubtitle,
} from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { Button } from "@/components/ui/button.js";
import { Disclosure } from "@/components/ui/disclosure.js";
import { SettingsSearchInput } from "@/features/settings/shell/SettingsSearchInput.js";
import {
  SettingsEmptyState,
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";

export function RemoteDevicesSection({ management }: { management?: RemoteDeviceManagement }) {
  const { intl } = useLCodeIntl();
  const confirm = useConfirmDialog();
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string[]>([]);
  const [error, setError] = useState("");
  const pending = useRef(new Set<string>());
  const text = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `settings.remoteDevices.${key}` }, values);
  const run = async (
    device: RemoteDevice,
    action: "configure" | "reconnect" | "disconnect" | "remove",
  ) => {
    if (!management || pending.current.has(device.key)) return;
    pending.current.add(device.key);
    setBusy([...pending.current]);
    setError("");
    try {
      if (
        (action === "remove" || action === "disconnect") &&
        !(await confirm({
          title: text(`${action}Title`),
          description: text(`${action}Description`, { count: device.projects.length }),
          confirmLabel: text(action),
          cancelLabel: intl.formatMessage({ id: "common.cancel" }),
        }))
      )
        return;
      if (action === "configure") await management.onConfigure(device);
      else if (action === "reconnect") await management.onReconnect(device);
      else if (action === "disconnect") await management.onDisconnect(device);
      else await management.onRemove(device);
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      pending.current.delete(device.key);
      setBusy([...pending.current]);
    }
  };
  const devices = (management?.devices ?? []).filter((device) =>
    `${formatRemoteWorkspaceTargetSubtitle(device.target)} ${device.projects.map((project) => project.workspacePath).join(" ")}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  return (
    <div data-testid="remote-devices-settings" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-prose text-ui-sm leading-5 text-foreground-subtle">
          {text("description")}
        </p>
        <Button onClick={() => management?.onNew()} disabled={!management} className="shrink-0">
          <Plus className="size-4" />
          {text("new")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SettingsSearchInput
          type="text"
          aria-label={text("search")}
          placeholder={text("search")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onClear={() => setSearch("")}
          containerClassName="w-full max-w-md"
        />
        <span className="text-ui-sm tabular-nums text-foreground-subtle">
          {text("count", { count: devices.length })}
        </span>
      </div>
      {error ? (
        <SettingsNotice tone="destructive" role="alert">
          {error}
        </SettingsNotice>
      ) : null}
      {devices.length ? (
        <div className="space-y-3">
          {devices.map((device) => {
            const keys = device.projects.map(buildWorkspaceSessionKey);
            const connecting = keys.some((key) => management!.connectingKeys.includes(key));
            const failed =
              !device.connected &&
              !connecting &&
              device.projects.some((project) => project.lastConnectionError);
            const state = device.connected
              ? "connected"
              : connecting
                ? "connecting"
                : failed
                  ? "failed"
                  : "offline";
            const Icon =
              device.target.kind === "ssh"
                ? Server
                : device.target.kind === "wsl"
                  ? Terminal
                  : Boxes;
            const name =
              device.profile?.name ??
              (device.target.kind === "wsl"
                ? [device.target.distro || "WSL", device.target.user].filter(Boolean).join(" · ")
                : device.target.kind === "docker"
                  ? device.target.container
                  : formatRemoteWorkspaceHeaderHostLabel(device.target));
            const disabled = busy.includes(device.key);
            const logs =
              (device.profile && management!.logsByDeviceId?.[device.profile.id]) ??
              keys.flatMap((key) => management!.logs[key] ?? []);
            return (
              <article
                key={device.key}
                data-testid="remote-device-card"
                className="overflow-hidden rounded-xl border border-card-border bg-card"
              >
                <div className="space-y-4 p-4 sm:p-5">
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-surface text-foreground-subtle">
                      <Icon className="size-5" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="break-all text-ui-base font-medium text-foreground">
                          {name}
                        </h3>
                        <span data-device-state={state}>
                          <SettingsStatusBadge
                            tone={
                              device.connected
                                ? "success"
                                : failed
                                  ? "destructive"
                                  : connecting
                                    ? "brand"
                                    : "neutral"
                            }
                            showDot={!connecting}
                          >
                            {connecting ? (
                              <span className="inline-flex items-center gap-1">
                                <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
                                {text(state)}
                              </span>
                            ) : (
                              text(state)
                            )}
                          </SettingsStatusBadge>
                        </span>
                      </div>
                      <p className="break-all font-mono text-ui-sm text-foreground-subtle">
                        {formatRemoteWorkspaceTargetSubtitle(device.target)}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant={device.connected ? "secondary" : "default"}
                      disabled={disabled || connecting}
                      onClick={() =>
                        void run(device, device.connected ? "disconnect" : "reconnect")
                      }
                    >
                      {disabled ? (
                        <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />
                      ) : null}
                      {text(device.connected ? "disconnect" : "reconnect")}
                    </Button>
                    {!device.connected && device.sessionIds.length > 0 ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={disabled || connecting}
                        onClick={() => void run(device, "disconnect")}
                      >
                        {text("disconnect")}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled || connecting}
                      onClick={() => void run(device, "configure")}
                    >
                      <Pencil className="size-3.5" />
                      {text("configure")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => void run(device, "remove")}
                      className="text-foreground-subtle hover:text-destructive"
                    >
                      {text("remove")}
                    </Button>
                  </div>
                  <Disclosure label={text("projects", { count: device.projects.length })}>
                    <div className="mt-2 max-h-52 space-y-1 overflow-auto">
                      {device.projects.map((project) => (
                        <Button
                          key={buildWorkspaceSessionKey(project)}
                          size="sm"
                          variant="ghost"
                          disabled={disabled || connecting}
                          className="h-auto w-full justify-start whitespace-normal break-all text-left"
                          onClick={() => {
                            setError("");
                            void management!
                              .onOpenProject(buildWorkspaceSessionKey(project))
                              .catch((cause) => setError(getErrorMessage(cause)));
                          }}
                        >
                          <FolderOpen className="size-3.5 shrink-0" />
                          {project.workspacePath}
                        </Button>
                      ))}
                    </div>
                  </Disclosure>
                  {failed ? (
                    <SettingsNotice tone="destructive" surface="inset">
                      {
                        device.projects.find((project) => project.lastConnectionError)
                          ?.lastConnectionError
                      }
                    </SettingsNotice>
                  ) : null}
                </div>
                <Disclosure
                  className="border-t border-border/70 bg-surface/35 px-4 py-3 sm:px-5"
                  label={text("logs", { count: logs.length })}
                >
                  <div
                    role="region"
                    aria-label={text("logs", { count: logs.length })}
                    tabIndex={0}
                    className="mt-2 max-h-52 space-y-1 overflow-auto px-2 font-mono text-ui-sm text-foreground-subtle"
                  >
                    {logs.length ? (
                      logs.map((log, index) => (
                        <p key={`${log.id}:${index}`} className="break-words">
                          {log.timestamp} {log.message}
                        </p>
                      ))
                    ) : (
                      <p>{text("noLogs")}</p>
                    )}
                  </div>
                </Disclosure>
              </article>
            );
          })}
        </div>
      ) : (
        <SettingsEmptyState
          icon={<Server />}
          description={text(search ? "noMatches" : "empty")}
          className="py-10"
        />
      )}
      <p className="text-ui-sm text-foreground-subtlest">{text("manualReconnect")}</p>
    </div>
  );
}
