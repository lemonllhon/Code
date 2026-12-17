import type {
  RemoteControlConfigSetRequest,
  RemoteControlConfigSetResult,
  RemoteControlConfigSnapshot,
  RemoteControlGatewayUpdateRequest,
  RemoteControlGatewayUpdateResult,
  RemoteControlTestResult,
  RemoteDeviceDisconnectRequest,
  RemoteDeviceRenameRequest,
  RemoteDeviceRenameResult,
  RemoteDeviceRevokeRequest,
  RemoteDevicesRefreshResult,
  RemotePairingDecideRequest,
  RemotePairingStartRequest,
  RemotePairingStartResult,
  RemotePairingStatePush,
} from "../../domains/runtime-environment/remoteControl.js";

/** 远程控制（CF Workers 隧道）专用 IPC 通道名（cfworker-remote/PROTOCOL.md §6.3/§12）。 */
export const RemoteControlPlatformChannels = {
  /** Renderer → Main：开启配对等待（生成 roomId/capability 并出站注册房间） */
  RemotePairingStart: "lcode:remote-pairing-start",
  /** Renderer → Main：停止配对（room.stop、断出站、detach 桥） */
  RemotePairingStop: "lcode:remote-pairing-stop",
  /** Renderer → Main：对 pairing.requested 的用户裁决 */
  RemotePairingDecide: "lcode:remote-pairing-decide",
  /** Main → Renderer：配对面板与在线设备实时推送（唯一状态来源） */
  RemotePairingState: "lcode:remote-pairing-state",
  /** Renderer → Main：读取已授权设备列表 */
  RemoteDevicesRefresh: "lcode:remote-devices-refresh",
  /** Renderer → Main：吊销已授权设备 */
  RemoteDeviceRevoke: "lcode:remote-device-revoke",
  /** Renderer → Main：重命名已授权设备 */
  RemoteDeviceRename: "lcode:remote-device-rename",
  /** Renderer → Main：主动断开指定设备的本次连接（保留授权） */
  RemoteDeviceDisconnect: "lcode:remote-device-disconnect",
  /** Renderer → Main：读取远程控制配置与状态快照 */
  RemoteControlConfigGet: "lcode:remote-control-config-get",
  /** Renderer → Main：写入远程控制配置（accessKey 为 write-only） */
  RemoteControlConfigSet: "lcode:remote-control-config-set",
  /**Renderer → Main：测试桌面到 Worker 隧道的连通性 */
  RemoteControlTest: "lcode:remote-control-test",
  /** Renderer → Main：触发自建网关在线更新、本机直推更新包或立即热重启（契约 §14） */
  RemoteControlGatewayUpdate: "lcode:remote-control-gateway-update",
} as const;

export interface RemoteControlPlatformChannelContracts {
  [RemoteControlPlatformChannels.RemotePairingStart]: {
    request: RemotePairingStartRequest;
    response: RemotePairingStartResult;
  };
  [RemoteControlPlatformChannels.RemotePairingStop]: {
    request: void;
    response: void;
  };
  [RemoteControlPlatformChannels.RemotePairingDecide]: {
    request: RemotePairingDecideRequest;
    response: void;
  };
  [RemoteControlPlatformChannels.RemotePairingState]: {
    request: RemotePairingStatePush;
    response: void;
  };
  [RemoteControlPlatformChannels.RemoteDevicesRefresh]: {
    request: void;
    response: RemoteDevicesRefreshResult;
  };
  [RemoteControlPlatformChannels.RemoteDeviceRevoke]: {
    request: RemoteDeviceRevokeRequest;
    response: void;
  };
  [RemoteControlPlatformChannels.RemoteDeviceRename]: {
    request: RemoteDeviceRenameRequest;
    response: RemoteDeviceRenameResult;
  };
  [RemoteControlPlatformChannels.RemoteDeviceDisconnect]: {
    request: RemoteDeviceDisconnectRequest;
    response: void;
  };
  [RemoteControlPlatformChannels.RemoteControlConfigGet]: {
    request: void;
    response: RemoteControlConfigSnapshot;
  };
  [RemoteControlPlatformChannels.RemoteControlConfigSet]: {
    request: RemoteControlConfigSetRequest;
    response: RemoteControlConfigSetResult;
  };
  [RemoteControlPlatformChannels.RemoteControlTest]: {
    request: void;
    response: RemoteControlTestResult;
  };
  [RemoteControlPlatformChannels.RemoteControlGatewayUpdate]: {
    request: RemoteControlGatewayUpdateRequest;
    response: RemoteControlGatewayUpdateResult;
  };
}
