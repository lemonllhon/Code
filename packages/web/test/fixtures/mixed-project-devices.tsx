import type { ReactNode } from "react";
import type { IServiceAccessor } from "@lcode/services";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { RemoteProjectDevicesProvider } from "@/features/remote-connection/hooks/useRemoteProjectDevices.js";
import type { RemoteDevice } from "@/features/settings/remote-control/model/remoteDevices.js";
import { LazySettingsPage } from "@/features/app-shell/bootstrap/LazySettingsPage.js";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import { useTabStore, useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";

const directoryCalls: Array<{ deviceId: string; path: string; includeHidden?: boolean }> = [];
const createDirectoryCalls: Array<{ deviceId: string; parentPath: string; name: string }> = [];
const pendingDirectories = new Map<string, () => void>();
const pendingCreations = new Map<string, () => void>();
const createdChildrenByDevice = new Map<string, Map<string, string[]>>();

function joinFixturePath(parentPath: string, name: string): string {
  const sep = parentPath.includes("\\") && !parentPath.includes("/") ? "\\" : "/";
  if (
    parentPath === "/" ||
    /^[a-zA-Z]:[\\/]$/.test(parentPath) ||
    /^\\\\[^\\]+\\[^\\]+\\$/.test(parentPath)
  ) {
    return `${parentPath}${name}`;
  }
  const normalizedParent = parentPath.replace(/[\\/]+$/, "");
  return `${normalizedParent}${sep}${name}`;
}

function getDeviceCreatedChildren(deviceId: string, parentPath: string): string[] {
  return createdChildrenByDevice.get(deviceId)?.get(parentPath) ?? [];
}

function addDeviceCreatedChild(deviceId: string, parentPath: string, name: string): void {
  let byParent = createdChildrenByDevice.get(deviceId);
  if (!byParent) {
    byParent = new Map();
    createdChildrenByDevice.set(deviceId, byParent);
  }
  const current = byParent.get(parentPath) ?? [];
  if (!current.includes(name)) {
    byParent.set(parentPath, [...current, name]);
  }
}

Object.assign(globalThis, {
  __mixedDirectoryBrowser: {
    calls: () => directoryCalls,
    createCalls: () => createDirectoryCalls,
    release: (path: string) => pendingDirectories.get(path)?.(),
    releaseCreate: (name: string) => pendingCreations.get(name)?.(),
  },
});

export function MixedProjectDevicesFixture({
  services,
  children,
}: {
  services: IServiceAccessor;
  children: ReactNode;
}) {
  const sessions = useRemoteWorkspaceSessionStore((state) => state.sessionsById);
  const tabStore = useTabStoreApi();
  const managing = useTabStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.kind === "settings",
  );
  const devices: RemoteDevice[] = ["A", "B"].map((id) => ({
    key: id,
    target: { kind: "ssh", host: `${id.toLowerCase()}.example.test`, username: "dev" },
    profile: {
      id,
      name: `Device ${id}`,
      revision: 1,
      target: { kind: "ssh", host: `${id.toLowerCase()}.example.test`, username: "dev" },
    },
    projects: [],
    connected: Boolean(sessions[id]),
    sessionIds: sessions[id] ? [id] : [],
  }));
  const connect = async (device: RemoteDevice) => {
    const targetServices = {
      ...services,
      systemService: {
        ...services.systemService,
        info: async () => ({
          ...(await services.systemService.info()),
          homedir: new URLSearchParams(location.search).get("remoteHome") || "/app",
        }),
      },
      fileService: {
        ...services.fileService,
        resolvePath: async ({ path }: { path: string }) => path,
        readdir: async ({ path, includeHidden }: { path: string; includeHidden?: boolean }) => {
          directoryCalls.push({ deviceId: device.key, path, includeHidden });
          if (path === "/denied") throw new Error("fixture-permission-denied");
          if (path === "/slow")
            await new Promise<void>((resolve) => pendingDirectories.set(path, resolve));
          const baseNames =
            path === "/"
              ? ["app", "bin", ...Array.from({ length: 60 }, (_, i) => `folder-${i}`)]
              : path === "/app"
                ? ["src", "projects", ".config", "README.md"]
                : [];
          const names = [...new Set([...baseNames, ...getDeviceCreatedChildren(device.key, path)])];
          return names
            .filter((name) => includeHidden || !name.startsWith("."))
            .map((name) => ({
              name,
              path: joinFixturePath(path, name),
              type: name === "README.md" ? "file" : "directory",
              isSymbolicLink: name === "bin",
            }));
        },
        createDirectory: async ({ parentPath, name }: { parentPath: string; name: string }) => {
          createDirectoryCalls.push({ deviceId: device.key, parentPath, name });
          if (name === "unsupported-remote") {
            throw new Error("Method not found: createDirectory");
          }
          if (name === "denied-folder") {
            throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
          }
          if (name === "slow-folder") {
            await new Promise<void>((resolve) => pendingCreations.set(name, resolve));
          }
          const existingBase =
            parentPath === "/"
              ? ["app", "bin", ...Array.from({ length: 60 }, (_, i) => `folder-${i}`)]
              : parentPath === "/app"
                ? ["src", "projects", ".config", "README.md"]
                : [];
          const existing = [...existingBase, ...getDeviceCreatedChildren(device.key, parentPath)];
          if (existing.includes(name)) {
            throw Object.assign(new Error("EEXIST: file already exists"), { code: "EEXIST" });
          }
          addDeviceCreatedChild(device.key, parentPath, name);
          return { path: joinFixturePath(parentPath, name) };
        },
        stat: async ({ path }: { path: string }) => ({
          path,
          type: path === "/invalid" ? "file" : "directory",
        }),
      },
    } as IServiceAccessor;
    useRemoteWorkspaceSessionStore.getState().registerSession({
      sessionId: device.key,
      deviceId: device.key,
      target: device.target,
      services: targetServices,
    });
  };
  const model = {
    devices,
    connectingKeys: [],
    logs: {},
    onNew() {},
    onConfigure: connect,
    onReconnect: connect,
    onDisconnect: async (device: RemoteDevice) =>
      useRemoteWorkspaceSessionStore.getState().unregisterSession(device.key),
    onRemove: async () => {},
    onOpenProject: async () => {},
  };
  return (
    <RemoteProjectDevicesProvider
      value={{
        suspended: managing,
        manage: () => {
          setPendingSettingsSection("remoteDevices");
          tabStore.getState().openSettingsTab();
        },
        model,
      }}
    >
      {children}
      {managing ? (
        <div data-testid="mixed-device-settings" className="fixed inset-0 z-50 bg-background">
          <LazySettingsPage
            isDesktop
            remoteDevices={model}
            onBack={() => {
              const state = tabStore.getState();
              if (state.activeWorkspacePath)
                state.activateTabByPath(state.activeWorkspacePath, {
                  workspaceIdentity: state.activeWorkspaceIdentity ?? undefined,
                });
            }}
          />
        </div>
      ) : null}
    </RemoteProjectDevicesProvider>
  );
}
