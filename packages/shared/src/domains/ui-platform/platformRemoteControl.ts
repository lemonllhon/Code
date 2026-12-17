import type {
  RemoteControlConfigSetRequest,
  RemoteControlConfigSetResult,
  RemoteControlConfigSnapshot,
  RemoteControlGatewayUpdateRequest,
  RemoteControlGatewayUpdateResult,
  RemoteControlTestResult,
  RemoteDeviceRenameRequest,
  RemoteDeviceRenameResult,
  RemoteDevicesRefreshResult,
  RemotePairingDecideRequest,
  RemotePairingStartRequest,
  RemotePairingStartResult,
  RemotePairingStatePush,
} from "../runtime-environment/remoteControl.js";

/** 远程控制（CF Workers 隧道）的平台能力子面；仅 Desktop 实现，Web/旧 preload 为 undefined。 */
export interface IPlatformRemoteControlService {
  /** 开启配对等待并出站注册房间；仅 Desktop 实现。 */
  startRemotePairing?(request?: RemotePairingStartRequest): Promise<RemotePairingStartResult>;

  /** 停止配对：room.stop、断出站、detach 桥；仅 Desktop 实现。 */
  stopRemotePairing?(): Promise<void>;

  /** 对 pairing.requested 做用户裁决（允许/拒绝此设备，可选自定义名称）；仅 Desktop 实现。 */
  decideRemotePairing?(request: RemotePairingDecideRequest): Promise<void>;

  /** 订阅配对面板与在线设备实时推送（状态唯一来源）；仅 Desktop 实现。 */
  onRemotePairingState?(handler: (state: RemotePairingStatePush) => void): () => void;

  /** 读取已授权设备列表（含实时在线状态）；仅 Desktop 实现。 */
  listRemoteDevices?(): Promise<RemoteDevicesRefreshResult>;

  /** 吊销已授权设备：立即断开其现有连接并使凭据失效；仅 Desktop 实现。 */
  revokeRemoteDevice?(deviceId: string): Promise<void>;

  /** 重命名已授权设备并同步到 Worker；仅 Desktop 实现。 */
  renameRemoteDevice?(request: RemoteDeviceRenameRequest): Promise<RemoteDeviceRenameResult>;

  /** 主动断开指定设备的本次连接（4009），保留永久授权；仅 Desktop 实现。 */
  disconnectRemoteDevice?(deviceId: string): Promise<void>;

  /** 读取远程控制配置与配对/设备快照；接入 Key 只回 hasAccessKey，永不回明文；仅 Desktop 实现。 */
  getRemoteControlConfig?(): Promise<RemoteControlConfigSnapshot>;

  /** 写入远程控制配置；accessKey 为 write-only，进凭据集中存储；仅 Desktop 实现。 */
  setRemoteControlConfig?(
    request: RemoteControlConfigSetRequest,
  ): Promise<RemoteControlConfigSetResult>;

  /** 测试桌面到 Worker 隧道的连通性（Main 持接入 Key 调 /api/health）；仅 Desktop 实现。 */
  testRemoteControlConnection?(): Promise<RemoteControlTestResult>;

  /** 管理自建远控网关版本更新（在线拉取 / 本机直推更新包 / 立即重启切换）；仅 Desktop 实现。 */
  updateRemoteControlGateway?(
    request: RemoteControlGatewayUpdateRequest,
  ): Promise<RemoteControlGatewayUpdateResult>;
}
