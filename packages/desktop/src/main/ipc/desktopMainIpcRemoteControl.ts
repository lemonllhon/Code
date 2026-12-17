import { BrowserWindow, ipcMain } from "electron";
import {
  DEFAULT_REMOTE_CONTROL_PAIRING_TTL_MS,
  formatZodError,
  PlatformChannels,
  remoteControlConfigSetRequestSchema,
  remoteControlGatewayUpdateRequestSchema,
  remoteDeviceDisconnectRequestSchema,
  remoteDeviceRenameRequestSchema,
  remoteDeviceRevokeRequestSchema,
  remotePairingDecideRequestSchema,
  remotePairingStartRequestSchema,
  type RemoteControlConfigSetRequest,
  type RemoteControlConfigSetResult,
  type RemoteControlConfigSnapshot,
  type RemoteControlGatewayUpdateRequest,
  type RemoteControlGatewayUpdateResult,
  type RemoteControlTestResult,
  type RemoteDeviceDisconnectRequest,
  type RemoteDeviceRenameRequest,
  type RemoteDeviceRenameResult,
  type RemoteDeviceRevokeRequest,
  type RemoteDevicesRefreshResult,
  type RemotePairingDecideRequest,
  type RemotePairingStartRequest,
  type RemotePairingStartResult,
} from "@lcode/shared";

export interface DesktopRemoteControlIpcHandlers {
  startPairing: (request: RemotePairingStartRequest) => Promise<RemotePairingStartResult>;
  stopPairing: () => Promise<void>;
  decidePairing: (request: RemotePairingDecideRequest) => Promise<void>;
  refreshDevices: () => Promise<RemoteDevicesRefreshResult>;
  renameDevice?: (request: RemoteDeviceRenameRequest) => Promise<RemoteDeviceRenameResult>;
  disconnectDevice?: (request: RemoteDeviceDisconnectRequest) => Promise<void>;
  revokeDevice: (request: RemoteDeviceRevokeRequest) => Promise<void>;
  getConfigSnapshot: () => Promise<RemoteControlConfigSnapshot>;
  testConnection: () => Promise<RemoteControlTestResult>;
  updateGateway?: (
    request: RemoteControlGatewayUpdateRequest,
  ) => Promise<RemoteControlGatewayUpdateResult>;
  setConfig: (request: RemoteControlConfigSetRequest) => Promise<RemoteControlConfigSetResult>;
}

/** 注册手机/远程控制（cfworker-remote §6.3/§12）的 Main IPC 通道。 */
export function registerRemoteControlIpcHandlers(options: {
  logger: { warn: (...args: unknown[]) => void };
  remoteControl?: DesktopRemoteControlIpcHandlers;
}): void {
  const notSupported = () => ({ success: false, error: "not_supported" }) as const;

  ipcMain.handle(PlatformChannels.RemotePairingStart, async (event, rawPayload: unknown) => {
    if (!options.remoteControl) return notSupported();
    const parsed = remotePairingStartRequestSchema.safeParse(rawPayload ?? {});
    if (!parsed.success) {
      const error = `Invalid remote-pairing-start payload: ${formatZodError(parsed.error)}`;
      options.logger.warn("[remote-pairing-start]", error);
      return { success: false, error } satisfies RemotePairingStartResult;
    }
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (!senderWindow) {
      options.logger.warn("[remote-pairing-start] sender window not found");
      return { success: false, error: "WINDOW_NOT_FOUND" } satisfies RemotePairingStartResult;
    }
    const target = parsed.data.target
      ? { ...parsed.data.target, windowId: senderWindow.id }
      : undefined;
    return options.remoteControl.startPairing({ target });
  });

  ipcMain.handle(PlatformChannels.RemotePairingStop, async () => {
    if (!options.remoteControl) return;
    await options.remoteControl.stopPairing();
  });

  ipcMain.handle(PlatformChannels.RemotePairingDecide, async (_event, rawPayload: unknown) => {
    if (!options.remoteControl) return;
    const parsed = remotePairingDecideRequestSchema.safeParse(rawPayload);
    if (!parsed.success) {
      options.logger.warn(
        `[remote-pairing-decide] invalid payload: ${formatZodError(parsed.error)}`,
      );
      return;
    }
    await options.remoteControl.decidePairing(parsed.data);
  });

  ipcMain.handle(PlatformChannels.RemoteDevicesRefresh, async () => {
    if (!options.remoteControl) return { devices: [] };
    return options.remoteControl.refreshDevices();
  });

  ipcMain.handle(PlatformChannels.RemoteDeviceRevoke, async (_event, rawPayload: unknown) => {
    if (!options.remoteControl) return;
    const parsed = remoteDeviceRevokeRequestSchema.safeParse(rawPayload);
    if (!parsed.success) {
      options.logger.warn(
        `[remote-device-revoke] invalid payload: ${formatZodError(parsed.error)}`,
      );
      return;
    }
    await options.remoteControl.revokeDevice(parsed.data);
  });

  ipcMain.handle(PlatformChannels.RemoteDeviceRename, async (_event, rawPayload: unknown) => {
    if (!options.remoteControl?.renameDevice) return notSupported();
    const parsed = remoteDeviceRenameRequestSchema.safeParse(rawPayload);
    if (!parsed.success) {
      const error = `Invalid remote-device-rename payload: ${formatZodError(parsed.error)}`;
      options.logger.warn("[remote-device-rename]", error);
      return { success: false, error } satisfies RemoteDeviceRenameResult;
    }
    return options.remoteControl.renameDevice(parsed.data);
  });

  ipcMain.handle(PlatformChannels.RemoteDeviceDisconnect, async (_event, rawPayload: unknown) => {
    if (!options.remoteControl?.disconnectDevice) return;
    const parsed = remoteDeviceDisconnectRequestSchema.safeParse(rawPayload);
    if (!parsed.success) {
      options.logger.warn(
        `[remote-device-disconnect] invalid payload: ${formatZodError(parsed.error)}`,
      );
      return;
    }
    await options.remoteControl.disconnectDevice(parsed.data);
  });

  ipcMain.handle(PlatformChannels.RemoteControlConfigGet, async () => {
    if (!options.remoteControl) {
      return {
        enabled: false,
        workerBaseUrl: "",
        hasAccessKey: false,
        pairingTtlMs: DEFAULT_REMOTE_CONTROL_PAIRING_TTL_MS,
        allowNewDevices: true,
        idleDisconnectMs: 0,
        pairing: null,
        pairingUrl: null,
      } satisfies RemoteControlConfigSnapshot;
    }
    return options.remoteControl.getConfigSnapshot();
  });

  ipcMain.handle(PlatformChannels.RemoteControlTest, async () => {
    if (!options.remoteControl) {
      return { success: false, error: "not_supported" } satisfies RemoteControlTestResult;
    }
    return options.remoteControl.testConnection();
  });

  ipcMain.handle(
    PlatformChannels.RemoteControlGatewayUpdate,
    async (_event, rawPayload: unknown) => {
      if (!options.remoteControl?.updateGateway) {
        return notSupported() satisfies RemoteControlGatewayUpdateResult;
      }
      const parsed = remoteControlGatewayUpdateRequestSchema.safeParse(rawPayload);
      if (!parsed.success) {
        const error = `Invalid remote-control-gateway-update payload: ${formatZodError(parsed.error)}`;
        options.logger.warn("[remote-control-gateway-update]", error);
        return { success: false, error } satisfies RemoteControlGatewayUpdateResult;
      }
      return options.remoteControl.updateGateway(parsed.data);
    },
  );

  ipcMain.handle(PlatformChannels.RemoteControlConfigSet, async (_event, rawPayload: unknown) => {
    if (!options.remoteControl) return notSupported();
    const parsed = remoteControlConfigSetRequestSchema.safeParse(rawPayload);
    if (!parsed.success) {
      const error = `Invalid remote-control-config-set payload: ${formatZodError(parsed.error)}`;
      options.logger.warn("[remote-control-config-set]", error);
      return { success: false, error } satisfies RemoteControlConfigSetResult;
    }
    return options.remoteControl.setConfig(parsed.data);
  });
}
