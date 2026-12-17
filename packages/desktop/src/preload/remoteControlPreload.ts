import type { IpcRenderer } from "electron";
import {
  PlatformChannels,
  type RemoteControlConfigSetRequest,
  type RemoteControlGatewayUpdateRequest,
  type RemoteDeviceRenameRequest,
  type RemotePairingDecideRequest,
  type RemotePairingStartRequest,
  type RemotePairingStatePush,
} from "@lcode/shared";

/** 远程控制 preload 能力面，单独成模块以保持 preload 入口精简。 */
export function createRemoteControlPreloadApi(ipcRenderer: IpcRenderer) {
  return {
    startRemotePairing: (request?: RemotePairingStartRequest) =>
      ipcRenderer.invoke(PlatformChannels.RemotePairingStart, request ?? {}),
    stopRemotePairing: (): Promise<void> => ipcRenderer.invoke(PlatformChannels.RemotePairingStop),
    decideRemotePairing: (request: RemotePairingDecideRequest) =>
      ipcRenderer.invoke(PlatformChannels.RemotePairingDecide, request),
    onRemotePairingState: (callback: (state: RemotePairingStatePush) => void) => {
      const handler = (_event: unknown, state: unknown) =>
        callback(state as RemotePairingStatePush);
      ipcRenderer.on(PlatformChannels.RemotePairingState, handler);
      return () => ipcRenderer.removeListener(PlatformChannels.RemotePairingState, handler);
    },
    listRemoteDevices: () => ipcRenderer.invoke(PlatformChannels.RemoteDevicesRefresh),
    revokeRemoteDevice: (deviceId: string) =>
      ipcRenderer.invoke(PlatformChannels.RemoteDeviceRevoke, { deviceId }),
    renameRemoteDevice: (request: RemoteDeviceRenameRequest) =>
      ipcRenderer.invoke(PlatformChannels.RemoteDeviceRename, request),
    disconnectRemoteDevice: (deviceId: string) =>
      ipcRenderer.invoke(PlatformChannels.RemoteDeviceDisconnect, { deviceId }),
    getRemoteControlConfig: () => ipcRenderer.invoke(PlatformChannels.RemoteControlConfigGet),
    setRemoteControlConfig: (request: RemoteControlConfigSetRequest) =>
      ipcRenderer.invoke(PlatformChannels.RemoteControlConfigSet, request),
    testRemoteControlConnection: () => ipcRenderer.invoke(PlatformChannels.RemoteControlTest),
    updateRemoteControlGateway: (request: RemoteControlGatewayUpdateRequest) =>
      ipcRenderer.invoke(PlatformChannels.RemoteControlGatewayUpdate, request),
  };
}
