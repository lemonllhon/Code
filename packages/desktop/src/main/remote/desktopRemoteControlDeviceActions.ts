import {
  remoteControlDisplayNameSchema,
  type RemoteControlClientKind,
  type RemoteControlDevice,
  type RemoteControlPersistedDevice,
  type RemoteDeviceRenameRequest,
  type RemoteDeviceRenameResult,
  type RemoteDevicesRefreshResult,
  type RemotePairingStatePush,
} from "@lcode/shared";
import type { RemoteControlStore } from "./desktopRemoteControlStore.js";
import type { RemoteControlTunnelSession } from "./desktopRemoteControlTunnel.js";

export interface RemoteControlDeviceActionsDeps {
  store: RemoteControlStore;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
  now: () => number;
  getCachedDevices: () => RemoteControlPersistedDevice[];
  setCachedDevices: (devices: RemoteControlPersistedDevice[]) => void;
  projectDevices: (persisted?: RemoteControlPersistedDevice[]) => RemoteControlDevice[];
  getBridge: (deviceId: string) => { deviceName: string } | undefined;
  getBridgeDeviceIds: () => string[];
  getSession: () => {
    roomId: string;
    multiDevice: boolean;
    tunnel: RemoteControlTunnelSession;
  } | null;
  getLastPairingStatePush: () => RemotePairingStatePush | null;
  teardownBridge: (reason: string, deviceId?: string) => void;
  pushState: (state: RemotePairingStatePush) => void;
}

/** 封装已授权设备的持久化、刷新、重命名、单设备断开与吊销，避免 controller 单文件膨胀。 */
export function createRemoteControlDeviceActions(deps: RemoteControlDeviceActionsDeps) {
  function broadcastAfterDeviceMutation(): void {
    const current = deps.getSession();
    if (current?.multiDevice) {
      deps.pushState({ state: "waiting", roomId: current.roomId });
    } else {
      const last = deps.getLastPairingStatePush();
      deps.pushState(last ? { ...last } : { state: "stopped" });
    }
  }

  async function persistDevice(entry: {
    deviceId: string;
    deviceName: string;
    clientKind?: RemoteControlClientKind;
    credHash: string;
    grantedAt: number;
  }): Promise<void> {
    const nextRecord: RemoteControlPersistedDevice = {
      deviceId: entry.deviceId,
      deviceName: entry.deviceName,
      ...(entry.clientKind ? { clientKind: entry.clientKind } : {}),
      credHash: entry.credHash,
      grantedAt: entry.grantedAt,
      lastSeenAt: entry.grantedAt,
    };
    deps.setCachedDevices([
      ...deps.getCachedDevices().filter((device) => device.deviceId !== entry.deviceId),
      nextRecord,
    ]);
    try {
      await deps.store.updateDevices(
        (devices) => [
          ...devices.filter((device) => device.deviceId !== entry.deviceId),
          nextRecord,
        ],
        deps.getBridgeDeviceIds(),
      );
      deps.setCachedDevices(await deps.store.loadDevices());
    } catch (error) {
      deps.logger.warn("[remote-control] persist paired device failed:", error);
    }
  }

  async function touchDeviceLastSeen(deviceId: string): Promise<void> {
    const seenAt = deps.now();
    deps.setCachedDevices(
      deps
        .getCachedDevices()
        .map((device) =>
          device.deviceId === deviceId ? { ...device, lastSeenAt: seenAt } : device,
        ),
    );
    try {
      await deps.store.updateDevices(
        (devices) =>
          devices.map((device) =>
            device.deviceId === deviceId ? { ...device, lastSeenAt: seenAt } : device,
          ),
        deps.getBridgeDeviceIds(),
      );
    } catch (error) {
      deps.logger.warn("[remote-control] touch device lastSeenAt failed:", error);
    }
  }

  async function refreshDevices(): Promise<RemoteDevicesRefreshResult> {
    const devices = await deps.store.loadDevices();
    deps.setCachedDevices(devices);
    return { devices: deps.projectDevices(devices) };
  }

  async function renameDevice(
    request: RemoteDeviceRenameRequest,
  ): Promise<RemoteDeviceRenameResult> {
    const parsedName = remoteControlDisplayNameSchema.safeParse(request.deviceName.trim());
    if (!parsedName.success) {
      return { success: false, error: "DEVICE_NAME_INVALID" };
    }
    const nextName = parsedName.data;
    const existingDevices = await deps.store.loadDevices();
    deps.setCachedDevices(existingDevices);
    if (!existingDevices.some((device) => device.deviceId === request.deviceId)) {
      return { success: false, error: "DEVICE_NOT_FOUND" };
    }
    await deps.store.updateDevices(
      (devices) =>
        devices.map((device) =>
          device.deviceId === request.deviceId ? { ...device, deviceName: nextName } : device,
        ),
      deps.getBridgeDeviceIds(),
    );
    deps.setCachedDevices(await deps.store.loadDevices());
    const activeBridge = deps.getBridge(request.deviceId);
    if (activeBridge) activeBridge.deviceName = nextName;
    deps.getSession()?.tunnel.renameDevice?.(request.deviceId, nextName);
    broadcastAfterDeviceMutation();
    deps.logger.info("[remote-control] device renamed", { deviceId: request.deviceId });
    return { success: true, deviceName: nextName };
  }

  async function disconnectDevice(deviceId: string): Promise<void> {
    const current = deps.getSession();
    if (!current || !deps.getBridge(deviceId)) return;
    current.tunnel.closeBridge(deviceId, 4009);
    deps.teardownBridge("device-disconnected", deviceId);
    await touchDeviceLastSeen(deviceId);
    deps.pushState(
      current.multiDevice
        ? { state: "waiting", roomId: current.roomId }
        : { state: "reconnecting", roomId: current.roomId },
    );
    deps.logger.info("[remote-control] device disconnected by desktop", { deviceId });
  }

  async function revokeDevice(deviceId: string): Promise<void> {
    await deps.store.updateDevices(
      (devices) => devices.filter((device) => device.deviceId !== deviceId),
      deps.getBridgeDeviceIds(),
    );
    deps.setCachedDevices(await deps.store.loadDevices());
    deps.teardownBridge("device-revoked", deviceId);
    deps.getSession()?.tunnel.revokeDevice(deviceId);
    broadcastAfterDeviceMutation();
    deps.logger.info("[remote-control] device revoked", { deviceId });
  }

  return {
    persistDevice,
    touchDeviceLastSeen,
    refreshDevices,
    renameDevice,
    disconnectDevice,
    revokeDevice,
  };
}
