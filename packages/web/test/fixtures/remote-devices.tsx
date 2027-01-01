import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  buildRemoteWorkspaceIdentity,
  stripRemoteTargetSecrets,
  type RemoteTarget,
  type RemoteWorkspaceSessionEntry,
  type RemoteDeviceDefinition,
  type RemoteDeviceMutationResult,
} from "@lcode/shared";
import { RemoteDevicesSection } from "@/features/settings/remote-control/RemoteDevicesSection.js";
import { RemoteProjectFolderPicker } from "@/features/sidebar/tree/RemoteProjectFolderPicker.js";
import { RemoteProjectDevicesProvider } from "@/features/remote-connection/hooks/useRemoteProjectDevices.js";
import { Dialog, DialogContent } from "@/components/ui/dialog.js";
import { useRemoteDeviceManagement } from "@/features/settings/remote-control/hooks/useRemoteDeviceManagement.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { TabStoreProvider, useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ConfirmDialogHost } from "@/shared/components/ConfirmDialog.js";
import { WorkspaceSettingsLayer } from "@/features/app-shell/bootstrap/WorkspaceSettingsLayer.js";
import { StoreProvider } from "@/shared/store/StoreProvider.js";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import {
  buildWorkspaceSessionKey,
  createRemoteTargetFromSnapshot,
} from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { services as defaults } from "./sidebar-file-tree-service.js";
import { platform } from "./git-backup-platform.js";
import { useReconnectingRemoteWorkspaceLogs } from "@/features/app-shell/bootstrap/useReconnectingRemoteWorkspaceLogs.js";
import "@/styles/index.css";

const params = new URLSearchParams(location.search);
const logListeners = new Set<(entry: import("@lcode/shared").RemoteConnectionRuntimeLog) => void>();
const fixturePlatform = {
  ...platform,
  onRemoteConnectionLog: (
    listener: (entry: import("@lcode/shared").RemoteConnectionRuntimeLog) => void,
  ) => {
    logListeners.add(listener);
    return () => {
      logListeners.delete(listener);
    };
  },
};
const credentials = new Map<string, string>();
const receipts = new Map<string, RemoteDeviceMutationResult>();
let loseNextDeviceResponse = false;
const services = {
  ...defaults,
  credentialService: {
    ...defaults.credentialService,
    load: async (key: string) =>
      credentials.get(key) ?? (key === "fixture-key" ? "fixture-password" : null),
    delete: async (key: string) => {
      credentials.delete(key);
    },
    save: async (key: string, value: string) => {
      credentials.set(key, value);
    },
  },
  settingService: {
    ...defaults.settingService,
    get: async () => ({
      ...(await defaults.settingService.get()),
      remoteDevices: { version: 1 as const, devices: profiles },
    }),
    mutateRemoteDevice: async (request: import("@lcode/shared").RemoteDeviceMutationRequest) => {
      calls.push({
        action: request.type,
        deviceId: request.deviceId,
        operationId: request.operationId,
      });
      const receipt = receipts.get(request.operationId);
      if (receipt) return receipt;
      const previous = profiles.find((profile) => profile.id === request.deviceId);
      if ((previous?.revision ?? null) !== request.expectedRevision)
        return { status: "conflict" as const, device: previous ?? null };
      profiles = profiles.filter((profile) => profile.id !== request.deviceId);
      const saved =
        request.type === "save"
          ? {
              id: request.deviceId,
              name: request.name,
              target: request.target,
              revision: (previous?.revision ?? 0) + 1,
            }
          : null;
      if (saved) profiles.push(saved);
      const result: RemoteDeviceMutationResult = { status: "applied", device: saved };
      receipts.set(request.operationId, result);
      if (loseNextDeviceResponse) {
        loseNextDeviceResponse = false;
        throw new Error("Fixture lost device save response");
      }
      return result;
    },
  },
};
const registry = useRemoteWorkspaceSessionStore.getState();
registry.registerBaseServices(services);
const ssh = {
  kind: "ssh" as const,
  host: "example.invalid",
  username: "fixture",
  port: 22,
  passwordCredentialKey: "fixture-key",
};
const history: RemoteWorkspaceSessionEntry[] = [
  {
    kind: "remote",
    target: ssh,
    workspacePath: "/one",
    lastOpenedAt: 1,
    lastConnectionStatus: "connected",
  },
  {
    kind: "remote",
    target: ssh,
    workspacePath: "/two",
    lastOpenedAt: 1,
    lastConnectionStatus: "connected",
  },
  {
    kind: "remote",
    target: { kind: "wsl", distro: "Fixture", user: "root" },
    workspacePath: "/one",
    lastOpenedAt: 1,
    lastConnectionStatus: "connected",
  },
  {
    kind: "remote",
    target: { kind: "docker", container: "fixture-container" },
    workspacePath: "/one",
    lastOpenedAt: 1,
    lastConnectionStatus: "failed",
    lastConnectionError: "Fixture offline",
  },
].map((entry) => ({
  ...entry,
  workspaceIdentity: buildRemoteWorkspaceIdentity(
    entry.workspacePath,
    entry.target as RemoteTarget,
  ),
})) as RemoteWorkspaceSessionEntry[];
let profiles: RemoteDeviceDefinition[] = [history[0]!, history[2]!, history[3]!].map(
  (entry, i) => ({
    id: `profile-${i}`,
    name:
      entry.target.kind === "ssh"
        ? entry.target.host
        : entry.target.kind === "wsl"
          ? entry.target.distro!
          : entry.target.container,
    revision: 1,
    target: entry.target,
  }),
);
function connect(entry: RemoteWorkspaceSessionEntry) {
  const sessionId = buildWorkspaceSessionKey(entry);
  registry.registerSession({
    sessionId,
    target: createRemoteTargetFromSnapshot(entry.target, {
      password: null,
      privateKeyPassphrase: null,
    }),
    services,
    workspacePath: entry.workspacePath,
    workspaceIdentity: entry.workspaceIdentity,
  });
  registry.bindWorkspaceIdentity(entry.workspaceIdentity!, sessionId);
}
history.slice(0, 2).forEach(connect);
if (params.has("picker")) profiles[0]!.target = { ...ssh, cloudflareAccess: true };
const calls: Record<string, unknown>[] = [];
let fail = false;
Object.assign(globalThis, {
  __remoteDevicesFixture: {
    calls,
    fail: (value: boolean) => {
      fail = value;
    },
    loseDeviceResponse: () => {
      loseNextDeviceResponse = true;
    },
    savedProfiles: () => profiles,
    credentialCount: () => credentials.size,
  },
});
function Fixture() {
  const tabs = useTabStoreApi();
  const [connecting, setConnecting] = useState<string[]>([]);
  const projectKey = buildWorkspaceSessionKey(history[0]!);
  const projectLogs = useReconnectingRemoteWorkspaceLogs({
    platform: fixturePlatform,
    reconnectingWorkspaceKeys: connecting,
    workspaceKeys: [projectKey],
    resolveWorkspaceTargetByKey: () => history[0]!.target,
    resolveWorkspaceRequestIdByKey: () => "project-attempt",
  });
  useEffect(() => {
    for (const entry of history.slice(0, 2))
      tabs.getState().addTab(entry.workspacePath, {
        workspaceIdentity: entry.workspaceIdentity,
        remoteTarget: entry.target as RemoteTarget,
        remoteSessionId: buildWorkspaceSessionKey(entry),
      });
    Object.assign(globalThis, { __remoteDeviceTabs: tabs });
  }, [tabs]);
  const management = useRemoteDeviceManagement({
    history,
    connectingKeys: [],
    logs: {
      [buildWorkspaceSessionKey(history[0]!)]: [
        {
          id: "fixture-log",
          level: "success",
          timestamp: "12:00:00",
          message: "Fixture connection ready",
        },
      ],
    },
    open: (preference) => {
      if (preference?.connectOnOpen && fail) throw new Error("Fixture reconnect failure");
      calls.push({
        action: preference?.preferredTarget ? "configure" : "new",
        host:
          preference?.preferredTarget?.kind === "ssh" ? preference.preferredTarget.host : undefined,
        auto: preference?.connectOnOpen ?? false,
        tunnel:
          preference?.preferredTarget?.kind === "ssh" &&
          preference.preferredTarget.cloudflareAccess,
        hasPassword:
          preference?.preferredTarget?.kind === "ssh" &&
          Boolean(preference.preferredTarget.password),
      });
      if (preference?.connectOnOpen) {
        const profile = preference.deviceIntent!.profile!;
        registry.registerSession({
          sessionId: `device-${profile.id}`,
          deviceId: profile.id,
          target: preference.preferredTarget,
          services,
        });
      }
    },
    reconnect: async (key, options) => {
      calls.push({ action: "reconnect", key, ...options });
      if (fail) throw new Error("Fixture reconnect failure");
      const entry = history.find((entry) => buildWorkspaceSessionKey(entry) === key)!;
      connect(entry);
    },
    disconnect: async (sessionId) => {
      calls.push({ action: "disconnect", sessionId });
      registry.unregisterSession(sessionId);
    },
    openProject: async (key) => {
      calls.push({ action: "open-project", key });
    },
    retain: () => {},
  });
  Object.assign(
    (globalThis as typeof globalThis & { __remoteDevicesFixture: object }).__remoteDevicesFixture,
    {
      beginAttempt: management.beginConnectionAttempt,
      projectConnecting: (value: boolean) => setConnecting(value ? [projectKey] : []),
      projectIsConnecting: () => connecting.length > 0,
      projectLogs: () => projectLogs.logsByWorkspaceKey,
      emitLog: (requestId: string, message: string) => {
        for (const listener of logListeners)
          listener({
            requestId,
            message,
            label: "remote-workspace-fixture",
            source: "fixture",
            timestamp: "12:00:00",
            level: "error",
          });
      },
      dropFixtureTunnel: () => registry.unregisterSession("fixture-route"),
      saveFixtureDevice: async (reconnectOnly = false, edit?: "route" | "host") => {
        const original: RemoteTarget = {
          kind: "ssh",
          host: "zero.invalid",
          username: "fixture",
          password: "fixture-device-secret",
          assetInstallMode: "remote-download",
          useProxy: true,
          proxyProfileId: "fixture-proxy",
        };
        const target: RemoteTarget =
          edit === "route"
            ? {
                ...original,
                useProxy: undefined,
                proxyProfileId: undefined,
                cloudflareAccess: true,
              }
            : edit === "host"
              ? { ...original, host: "replacement.invalid", password: undefined }
              : { ...original, port: 22 };
        const sessionId = `fixture-${edit ?? "device"}`;
        if (!useRemoteWorkspaceSessionStore.getState().sessionsById[sessionId])
          registry.registerSession({
            sessionId,
            services,
            target: stripRemoteTargetSecrets(target),
          });
        await management.saveConnected(sessionId, target, {
          deviceId: "fixture-zero",
          ...(reconnectOnly
            ? {
                reconnectTarget: original,
                profile: profiles.find((profile) => profile.id === "fixture-zero"),
              }
            : {}),
        });
      },
    },
  );
  return (
    <main className="mx-auto max-w-5xl p-4 sm:p-8">
      {params.has("picker") ? (
        <RemoteProjectDevicesProvider value={{ model: management, suspended: false, manage() {} }}>
          <Dialog open>
            <DialogContent>
              <RemoteProjectFolderPicker onAdd={() => {}} onCancel={() => {}} />
            </DialogContent>
          </Dialog>
        </RemoteProjectDevicesProvider>
      ) : params.has("settings") ? (
        <WorkspaceSettingsLayer
          isDesktop
          remoteDevices={management}
          workspaceScopedServices={params.has("unscoped") ? undefined : services}
          captionWorkspacePath="/fixture/project"
        />
      ) : (
        <>
          <h1 className="mb-5 text-ui-xl font-medium">
            {params.has("zh") ? "远程设备" : "Remote devices"}
          </h1>
          <RemoteDevicesSection management={management} />
        </>
      )}
      <ConfirmDialogHost />
    </main>
  );
}
const dark = !params.has("light");
if (params.has("settings")) setPendingSettingsSection("remoteDevices");
document.documentElement.className = dark ? "dark theme-zai-dark" : "theme-zai-light";
createRoot(document.getElementById("root")!).render(
  <PlatformProvider platform={fixturePlatform}>
    <ServiceProvider services={services}>
      <StoreProvider broadcastService={services.broadcastService}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale={params.has("zh") ? "zh-CN" : "en-US"}>
            <TooltipProvider>
              <Fixture />
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </StoreProvider>
    </ServiceProvider>
  </PlatformProvider>,
);
