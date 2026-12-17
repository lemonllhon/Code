/* 手机远程控制 controller:Main 侧的鉴权/配对/attachment 调度 owner。
 * 边界(方案 specs/mobile-remote-control-cf-workers.md §总体架构):Main 只做出站连接、
 * 配对确认、attachment 调度与 WS↔port 帧泵;不承载任务/会话业务状态,不为手机另起
 * Agent/Local Host/远程会话。手机 attachment 走 attachRemoteWorkspaceSessionHost
 * (desktopRemoteSessions.ts:832,本 controller 是其首个生产调用方)。 */
/* eslint-disable max-lines -- 配对状态机、凭据持久化与 attachment 调度共享同一会话闭包,拆分会引入跨文件状态漂移。 */
import { createHash, randomBytes } from "node:crypto";
import {
  buildRemotePairingUrl,
  isDefaultRemoteControlWorkerBaseUrl,
  HostMessageTypes,
  normalizeRemoteControlWorkerBaseUrl,
  PlatformChannels,
  remoteControlConfigSchema,
  type RemoteControlClientKind,
  type RemoteControlConfig,
  type RemoteControlConfigSetRequest,
  type RemoteControlConfigSetResult,
  type RemoteControlConfigSnapshot,
  type RemoteControlGatewayUpdateRequest,
  type RemoteControlGatewayUpdateResult,
  type RemoteControlPersistedDevice,
  type RemoteControlTestResult,
  type RemoteControlDevice,
  type RemotePairingDecideRequest,
  type RemotePairingMirrorTarget,
  type RemotePairingStartRequest,
  type RemotePairingStartResult,
  type RemotePairingStatePush,
} from "@lcode/shared";
import {
  createRemoteControlFramePump,
  type RemoteControlFramePump,
} from "./desktopRemoteControlFramePump.js";
import {
  createRemoteControlTunnelSession,
  readDefaultDesktopName,
  type RemoteControlTunnelSession,
} from "./desktopRemoteControlTunnel.js";
import {
  createRemoteControlStore,
  type RemoteControlCredentialService,
  type RemoteControlStore,
} from "./desktopRemoteControlStore.js";
import {
  buildRemoteControlConfigSnapshot,
  buildRemotePairingStatePush,
  projectRemoteControlDevices,
  releasePartialRemoteAttachment,
  resolveRemoteControlConfigPatch,
  testRemoteControlWorkerConnection,
} from "./desktopRemoteControlProjection.js";
import { createRemoteControlDeviceActions } from "./desktopRemoteControlDeviceActions.js";
import {
  executeRemoteControlGatewayUpdate,
  type GatewayHttpFetch,
} from "./desktopRemoteControlGatewayUpdate.js";

/** pairing.requested 的桌面侧裁决窗口;超时只撤面板 pending 态,Worker 侧自带配对超时。 */
const PAIRING_DECISION_TIMEOUT_MS = 120_000;
const RANDOM_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

interface RemoteControlControllerLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

/** attachRemoteWorkspaceSessionHost 的注入面(测试用 fake 替代,避免依赖 electron runtime)。 */
interface RemoteControlAttachmentPort {
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  start(): void;
  postMessage(data: Uint8Array): void;
  close(): void;
}

interface RemoteControlAttachmentHostProcess {
  postMessage(message: Record<string, unknown>): void;
}

export interface RemoteControlControllerOptions {
  logger: RemoteControlControllerLogger;
  credentialService: RemoteControlCredentialService;
  /** 注入 attachRemoteWorkspaceSessionHost(main/index.ts 装配时传 remoteSessionManager 的方法)。 */
  attachRemoteWorkspaceSessionHost: (params: {
    windowId: number;
    remoteSessionId: string;
    workspacePath: string;
    workspaceIdentity: string;
    workspaceKey: string;
    clientMode: "web-remote-replayable";
  }) => {
    process: RemoteControlAttachmentHostProcess;
    port: RemoteControlAttachmentPort;
    remoteKind: string;
    attachmentId: string;
  };
  /** 本地工作区镜像:scope:{kind:"local"} 第二 attachment(与 Renderer 共存,不互斥)。 */
  attachLocalWorkspaceSessionHost: (params: { windowId: number }) => {
    process: RemoteControlAttachmentHostProcess;
    port: RemoteControlAttachmentPort;
    remoteKind: string;
    attachmentId: string;
  };
  /** 状态推送到全部应用窗口(Main 负责广播;Renderer 面板只消费)。 */
  broadcast: (channel: string, payload: RemotePairingStatePush) => void;
  now?: () => number;
  createTunnelSession?: typeof createRemoteControlTunnelSession;
  /** 「测试连接」的 HTTP 注入面(测试用 fake;默认全局 fetch)。 */
  fetchHealth?: (
    url: string,
    init: { method: "POST"; headers: Record<string, string>; signal: AbortSignal },
  ) => Promise<{ ok: boolean; status: number; json?: () => Promise<unknown> }>;
  fetchGateway?: GatewayHttpFetch;
  fetchReleaseFeed?: GatewayHttpFetch;
}

interface ActivePairingSession {
  generation: number;
  roomId: string;
  capability: string;
  tunnel: RemoteControlTunnelSession;
  /** Worker 返回的房间过期时间;room.ready 之前用本地 TTL 估算。 */
  expiresAt: number | null;
  mirrorTarget?: RemotePairingMirrorTarget;
  multiDevice: boolean;
  workerBaseUrl: string;
  allowNewDevices: boolean;
}

interface PendingPairingRequest {
  requestId: string;
  deviceName: string;
  clientKind?: RemoteControlClientKind;
  ua: string;
  deadlineAt: number;
}

interface ActiveBridge {
  deviceId: string;
  deviceName: string;
  clientKind?: RemoteControlClientKind;
  connected: boolean;
  connectedAt: number | null;
  attachmentId: string;
  port: RemoteControlAttachmentPort;
  process: RemoteControlAttachmentHostProcess;
  pump: RemoteControlFramePump;
}

export function createRemoteControlController(options: RemoteControlControllerOptions) {
  const now = options.now ?? (() => Date.now());
  const createTunnelSession = options.createTunnelSession ?? createRemoteControlTunnelSession;
  const store: RemoteControlStore = createRemoteControlStore({
    credentialService: options.credentialService,
    logger: options.logger,
  });
  let session: ActivePairingSession | null = null;
  let nextSessionGeneration = 0;
  const bridges = new Map<string, ActiveBridge>();
  const pendingRequests = new Map<string, PendingPairingRequest>();
  const pendingTimers = new Map<string, NodeJS.Timeout>();
  /** 审批时用户指定的自定义别名（兼容旧 Worker 未回显 pairing.accept.deviceName 的场景）。 */
  const pendingCustomNames = new Map<string, string>();
  /** 已授权设备的内存镜像：供实时状态广播与 bridge.open 名称权威合并使用，唯一持久来源仍是 store。 */
  let cachedDevices: RemoteControlPersistedDevice[] = [];
  let pendingRequest: PendingPairingRequest | null = null;
  let pendingRequestTimer: NodeJS.Timeout | null = null;
  let idleDisconnectTimer: NodeJS.Timeout | null = null;
  /** 当前会话生效的空闲自动断开时长;桥结束/断开后按它重新布防(§3.4)。 */
  let activeIdleDisconnectMs = 0;
  let disposed = false;
  /** 多窗口共用一个 Main controller；代数让并发 start/stop 只允许最后一次意图落地。 */
  let pairingOperationGeneration = 0;
  let clientIdPromise: Promise<string> | null = null;
  /** 最近一次推送的配对状态;config-get 快照用它回复"订阅前已发生的状态"(§6.3)。 */
  let lastPairingStatePush: RemotePairingStatePush | null = null;

  async function loadOrCreateClientId(): Promise<string> {
    clientIdPromise ??= (async () => {
      const stored = await store.loadClientId();
      if (stored && RANDOM_ID_PATTERN.test(stored)) return stored;
      const clientId = randomBytes(32).toString("base64url");
      await store.saveClientId(clientId);
      return clientId;
    })().catch((err) => ((clientIdPromise = null), Promise.reject(err)));
    return clientIdPromise;
  }

  function projectDevices(
    persisted: RemoteControlPersistedDevice[] = cachedDevices,
  ): RemoteControlDevice[] {
    return projectRemoteControlDevices(persisted, bridges);
  }

  function pushState(state: RemotePairingStatePush): void {
    const validated = buildRemotePairingStatePush({
      state,
      session,
      cachedDevices,
      bridges,
      pendingRequests,
    });
    lastPairingStatePush = validated;
    try {
      options.broadcast(PlatformChannels.RemotePairingState, validated);
    } catch (error) {
      options.logger.warn("[remote-control] push pairing state failed:", error);
    }
  }

  function clearPendingRequestTimer(): void {
    for (const timer of pendingTimers.values()) clearTimeout(timer);
    pendingTimers.clear();
    if (!pendingRequestTimer) return;
    clearTimeout(pendingRequestTimer);
    pendingRequestTimer = null;
  }

  function clearIdleDisconnectTimer(): void {
    if (!idleDisconnectTimer) return;
    clearTimeout(idleDisconnectTimer);
    idleDisconnectTimer = null;
  }

  function armIdleDisconnectTimer(idleDisconnectMs: number): void {
    clearIdleDisconnectTimer();
    if (idleDisconnectMs <= 0) return;
    // 空闲自动断开是桌面本地策略(PROTOCOL.md §3.4):配对等待期间无人扫码/无人桥接
    // 超过设置时长即 room.stop;桥接建立后不再受其约束,避免切断正在镜像的会话。
    idleDisconnectTimer = setTimeout(() => {
      idleDisconnectTimer = null;
      if (!session || [...bridges.values()].some((bridge) => bridge.connected)) return;
      options.logger.info("[remote-control] idle disconnect fired, stopping room", {
        roomId: session.roomId,
      });
      void stopPairing("idle-disconnect");
    }, idleDisconnectMs);
    idleDisconnectTimer.unref?.();
  }

  /** 先停泵再 detach-service-port,顺序不可倒置(PROTOCOL.md §6.4);幂等。 */
  function teardownBridge(reason: string, deviceId?: string): void {
    const targets = deviceId
      ? [bridges.get(deviceId)].filter((value): value is ActiveBridge => !!value)
      : [...bridges.values()];
    for (const current of targets) {
      // 先从唯一注册表移除，再停泵/detach；端口的迟到 close 不能拆掉新 attachment。
      bridges.delete(current.deviceId);
      current.pump.stop();
      try {
        current.process.postMessage({
          type: HostMessageTypes.DetachServicePort,
          attachmentId: current.attachmentId,
        });
      } catch (error) {
        options.logger.warn("[remote-control] detach service port failed:", {
          attachmentId: current.attachmentId,
          reason,
          error,
        });
      }
      try {
        current.port.close();
      } catch {
        /* 已关闭 */
      }
    }
    if (session && !disposed && ![...bridges.values()].some((bridge) => bridge.connected))
      armIdleDisconnectTimer(activeIdleDisconnectMs);
  }

  const deviceActions = createRemoteControlDeviceActions({
    store,
    logger: options.logger,
    now,
    getCachedDevices: () => cachedDevices,
    setCachedDevices: (devices) => {
      cachedDevices = devices;
    },
    projectDevices,
    getBridge: (deviceId) => bridges.get(deviceId),
    getBridgeDeviceIds: () => [...bridges.keys()],
    getSession: () => session,
    getLastPairingStatePush: () => lastPairingStatePush,
    teardownBridge,
    pushState,
  });
  const {
    persistDevice,
    touchDeviceLastSeen,
    refreshDevices,
    renameDevice,
    disconnectDevice,
    revokeDevice,
  } = deviceActions;

  async function stopPairingInternal(
    reason: string,
    invalidatePendingStart: boolean,
  ): Promise<void> {
    if (invalidatePendingStart) pairingOperationGeneration += 1;
    clearPendingRequestTimer();
    pendingRequest = null;
    pendingRequests.clear();
    pendingCustomNames.clear();
    // teardownBridge 会按 activeIdleDisconnectMs 重新布防空闲定时器;
    // 必须在其之后再清除并复位时长,避免刚终止的会话留下存活定时器。
    teardownBridge(reason);
    const current = session;
    session = null;
    activeIdleDisconnectMs = 0;
    clearIdleDisconnectTimer();
    if (current) {
      current.tunnel.stopRoom();
    }
    pushState({ state: "stopped" });
  }

  async function stopPairing(reason: string): Promise<void> {
    // 手动/空闲停止只关闭监听意图；房间身份与设备表保留，之后开启不重复授权。
    const stopping = stopPairingInternal(reason, true);
    // 先提交写入再让出执行权，紧接着发生的退出屏障才能包含本次用户停止意图。
    const persisted = store.updateRecovery((current) =>
      current ? { ...current, listening: false } : null,
    );
    await Promise.all([stopping, persisted]);
  }

  async function startPairing(
    request: RemotePairingStartRequest,
    restoreOnly = false,
  ): Promise<RemotePairingStartResult> {
    const operationGeneration = ++pairingOperationGeneration;
    const superseded = (): RemotePairingStartResult => ({
      success: false,
      error: "PAIRING_REQUEST_SUPERSEDED",
    });
    const isCurrentOperation = () => operationGeneration === pairingOperationGeneration;
    if (disposed) {
      return { success: false, error: "REMOTE_CONTROL_DISPOSED" };
    }
    const persistedConfig = await store.loadConfig();
    if (!isCurrentOperation()) return superseded();
    if (!persistedConfig.enabled) {
      return { success: false, error: "REMOTE_CONTROL_DISABLED" };
    }
    const workerBaseUrl = normalizeRemoteControlWorkerBaseUrl(persistedConfig.workerBaseUrl);
    if (!workerBaseUrl) {
      return { success: false, error: "WORKER_BASE_URL_INVALID" };
    }
    const managedService = isDefaultRemoteControlWorkerBaseUrl(workerBaseUrl);
    // 修复依据：默认域名也可能由用户配置私有接入 Key；只允许空 Key，不应丢弃已保存凭据。
    const accessKey = await store.loadAccessKey(workerBaseUrl);
    if (!isCurrentOperation()) return superseded();
    if (!managedService && !accessKey) {
      return { success: false, error: "ACCESS_KEY_MISSING" };
    }

    const devices = await store.loadDevices();
    cachedDevices = devices;
    const recovery = await store.loadRecovery();
    if (!isCurrentOperation()) return superseded();
    const reusable =
      recovery?.persistentRoom === true &&
      recovery.workerBaseUrl === workerBaseUrl &&
      devices.length > 0;
    if (restoreOnly && (!reusable || !recovery.listening || !recovery.localTarget)) {
      return { success: false, error: "REMOTE_CONTROL_NOT_LISTENING" };
    }

    if (
      session?.multiDevice &&
      session.workerBaseUrl === workerBaseUrl &&
      JSON.stringify(session.mirrorTarget) === JSON.stringify(request.target)
    ) {
      // 新设备链接与活桥生命周期分离；刷新二维码只轮换 capability，不重建房间。
      const capability = randomBytes(32).toString("base64url");
      session.capability = capability;
      session.expiresAt = now() + persistedConfig.pairingTtlMs;
      session.tunnel.refreshPairing(
        createHash("sha256").update(capability).digest("base64url"),
        persistedConfig.pairingTtlMs,
      );
      pushState({ state: "waiting", roomId: session.roomId });
      return {
        success: true,
        roomId: session.roomId,
        expiresAt: session.expiresAt,
        pairingUrl: buildRemotePairingUrl({ workerBaseUrl, roomId: session.roomId, capability }),
      };
    }
    await stopPairingInternal("pairing-restart", false);

    // 原入口带 roomId；每次进程启动随机换房会让已授权浏览器永远只能重新扫码。
    // 仅复用 Worker 已确认保留 host 身份绑定的房间，避免离线旧入口被重新认领。
    const roomId = reusable ? recovery.roomId : randomBytes(16).toString("base64url");
    const capability = randomBytes(32).toString("base64url");
    const hostToken = reusable ? recovery.hostToken : randomBytes(32).toString("base64url");
    const clientId = await loadOrCreateClientId();
    if (!isCurrentOperation()) return superseded();
    const capHash = createHash("sha256").update(capability).digest("base64url");
    const expiresAt = now() + persistedConfig.pairingTtlMs;
    const pairingUrl = buildRemotePairingUrl({ workerBaseUrl, roomId, capability });
    const mirrorTarget = request.target;
    await store.updateRecovery(() => ({
      version: 1,
      workerBaseUrl,
      roomId,
      hostToken,
      listening: true,
      persistentRoom: reusable,
      localTarget: request.target?.kind === "local",
    }));
    if (!isCurrentOperation()) return superseded();

    const generation = ++nextSessionGeneration;
    const tunnel = createTunnelSession(
      {
        workerBaseUrl,
        accessKey: accessKey ?? undefined,
        clientId,
        hostToken,
        roomId,
        capHash,
        ttlMs: persistedConfig.pairingTtlMs,
        multiDevice: true,
        persistentRoom: true,
        desktopName: persistedConfig.desktopName,
        retryInitialRegistration: restoreOnly,
        devices: devices.map((device) => ({
          deviceId: device.deviceId,
          credHash: device.credHash,
          deviceName: device.deviceName,
          ...(device.clientKind ? { clientKind: device.clientKind } : {}),
        })),
      },
      {
        onRoomReady: (frame, refresh) => {
          if (session?.generation !== generation || frame.roomId !== roomId) return;
          // 旧 Worker 的刷新 ACK 会省略持久化字段；已接受的注册 ACK 随退出屏障提交。
          const persistentRoom = frame.multiDevice === true && frame.persistentRoom === true;
          if (!refresh)
            void store
              .updateRecovery((current) =>
                current?.roomId === roomId && current.listening
                  ? { ...current, persistentRoom }
                  : current,
              )
              .catch((error) =>
                options.logger.warn("[remote-control] persist recovery state failed:", error),
              );
          session.expiresAt = frame.expiresAt;
          session.multiDevice = frame.multiDevice === true;
          if (session.multiDevice) {
            pushState({ state: "waiting", roomId });
            return;
          }
          // 已桥接时 host socket 闪断重连(§3.3):DO 保留桥并忽略重发的 room.create,
          // 房间真实状态仍是 bridged,不能把面板推回 waiting(旧二维码已消费,重扫必拒)。
          if (bridges.size > 0) return;
          // null 表示旧 capability 已消费；等待授权设备恢复，不能重新展示旧二维码。
          if (frame.expiresAt === null) {
            pushState({ state: "reconnecting", roomId });
            return;
          }
          pushState({ state: "waiting", roomId: frame.roomId, expiresAt: frame.expiresAt });
        },
        onPairingRequested: (frame) => {
          if (session?.generation !== generation) return;
          if (!session.allowNewDevices) {
            // pairing.requested 必然来自未登记凭据的设备(已授权设备直接走 /ws + 凭据免确认
            // 重连,§4.3.2);允许新设备关闭时无需等待用户裁决,直接拒绝。
            options.logger.info("[remote-control] auto-reject pairing, new devices disabled", {
              deviceName: frame.deviceName,
            });
            tunnel.decide(frame.requestId, false, "new devices are not allowed");
            if (session.multiDevice) {
              pushState({ state: "waiting", roomId });
              return;
            }
            // capability 已消费(§2.2):推送 error 让面板感知本次拒绝,并与用户显式拒绝
            // 路径一致地立即重建房间,让面板回到可扫码状态而不是停在已失效的旧二维码。
            pushState({ state: "error", error: "NEW_DEVICE_REJECTED" });
            void startPairing({ target: session?.mirrorTarget })
              .then((result) => {
                if (!result.success) {
                  pushState({ state: "error", error: result.error });
                }
              })
              .catch((error: unknown) => {
                options.logger.warn(
                  "[remote-control] regenerate room after auto-reject failed:",
                  error,
                );
                pushState({ state: "error", error: "ROOM_REGENERATION_FAILED" });
              });
            return;
          }
          if (session.multiDevice) {
            // 重连重发的 requested 幂等；每个请求独立裁决窗口，互不覆盖。
            if (pendingRequests.has(frame.requestId)) return;
            pendingRequests.set(frame.requestId, {
              ...frame,
              deadlineAt: now() + PAIRING_DECISION_TIMEOUT_MS,
            });
            const timer = setTimeout(() => {
              pendingTimers.delete(frame.requestId);
              if (session?.generation !== generation || !pendingRequests.delete(frame.requestId))
                return;
              tunnel.decide(frame.requestId, false, "pairing decision timeout");
              pushState({ state: "waiting", roomId });
            }, PAIRING_DECISION_TIMEOUT_MS);
            timer.unref?.();
            pendingTimers.set(frame.requestId, timer);
            pushState({ state: "pairing", roomId });
            return;
          }
          pendingRequest = {
            requestId: frame.requestId,
            deviceName: frame.deviceName,
            ...(frame.clientKind ? { clientKind: frame.clientKind } : {}),
            ua: frame.ua,
            deadlineAt: now() + PAIRING_DECISION_TIMEOUT_MS,
          };
          clearPendingRequestTimer();
          pendingRequestTimer = setTimeout(() => {
            pendingRequestTimer = null;
            if (!pendingRequest || session?.generation !== generation) return;
            pendingRequest = null;
            pendingRequests.clear();
            // 桌面侧裁决窗口到点只撤 pending 展示;capability 已消费,重试需刷新二维码(§2.2)。
            pushState({ state: "waiting", roomId: session.roomId, expiresAt: session.expiresAt });
          }, PAIRING_DECISION_TIMEOUT_MS);
          pendingRequestTimer.unref?.();
          pushState({
            state: "pairing",
            roomId,
            pendingDevice: {
              requestId: frame.requestId,
              deviceName: frame.deviceName,
              ...(frame.clientKind ? { clientKind: frame.clientKind } : {}),
              ua: frame.ua,
            },
          });
        },
        onPairingAccepted: (frame) => {
          if (session?.generation !== generation) return;
          const pendingSnapshot = pendingRequests.get(frame.requestId);
          pendingRequests.delete(frame.requestId);
          const customName = pendingCustomNames.get(frame.requestId);
          pendingCustomNames.delete(frame.requestId);
          const timer = pendingTimers.get(frame.requestId);
          if (timer) clearTimeout(timer);
          pendingTimers.delete(frame.requestId);
          const resolvedName = customName || frame.deviceName;
          const resolvedClientKind = frame.clientKind ?? pendingSnapshot?.clientKind;
          void persistDevice({
            deviceId: frame.deviceId,
            deviceName: resolvedName,
            clientKind: resolvedClientKind,
            credHash: frame.credHash,
            grantedAt: frame.grantedAt,
          });
          if (customName && customName !== frame.deviceName) {
            tunnel.renameDevice?.(frame.deviceId, customName);
          }
          if (session?.multiDevice) {
            pushState({ state: "waiting", roomId });
          }
        },
        onPairingCancelled: (frame) => {
          if (session?.generation !== generation || frame.roomId !== roomId) return;
          pendingRequests.delete(frame.requestId);
          pendingCustomNames.delete(frame.requestId);
          const timer = pendingTimers.get(frame.requestId);
          if (timer) clearTimeout(timer);
          pendingTimers.delete(frame.requestId);
          pushState({ state: "waiting", roomId });
        },
        onBridgeOpen: (frame) => {
          if (session?.generation !== generation) return;
          handleBridgeOpen(
            roomId,
            frame.deviceId,
            frame.resumed,
            frame.connected ?? true,
            frame.deviceName ?? "",
            frame.clientKind,
          );
        },
        onBridgeDetached: (frame) => {
          // 宽限耗尽(或吊销命中)后 Worker 已断桥;桌面按契约执行 detach(§3.3/§6.4)。
          // 房间并未终止(session/tunnel 存活,手机仍可凭设备凭据重连再次 bridged),
          // 正常断桥属于恢复流程；旧实现的 BRIDGE_DETACHED error 会误导用户重新配对。
          if (session?.generation !== generation) return;
          if (!session.multiDevice && bridges.size && !bridges.has(frame.deviceId)) return;
          teardownBridge("bridge-detached", frame.deviceId);
          pushState({ state: "reconnecting", roomId });
        },
        onPeerDisconnected: (frame) => {
          if (session?.generation !== generation || !bridges.has(frame.deviceId)) return;
          const active = bridges.get(frame.deviceId)!;
          active.connected = false;
          active.connectedAt = null;
          if (![...bridges.values()].some((bridge) => bridge.connected))
            armIdleDisconnectTimer(activeIdleDisconnectMs);
          // 手机 60s 重连宽限内保持 attachment,由 v4 replayable 订阅缓冲补齐断口(§3.3)。
          options.logger.info("[remote-control] phone disconnected, waiting for resume", {
            deviceId: frame.deviceId,
          });
          void touchDeviceLastSeen(frame.deviceId);
          pushState({ state: "reconnecting", roomId });
        },
        onRoomInvalidated: (frame) => {
          if (session?.generation !== generation) return;
          options.logger.warn("[remote-control] room invalidated", {
            roomId: frame.roomId,
            failCount: frame.failCount,
          });
          teardownBridge("room-invalidated");
          clearPendingRequestTimer();
          pendingRequest = null;
          pendingRequests.clear();
          session = null;
          clearIdleDisconnectTimer();
          pushState({ state: "error", error: "ROOM_INVALIDATED" });
        },
        onRoomExpired: () => {
          if (session?.generation !== generation) return;
          teardownBridge("room-expired");
          clearPendingRequestTimer();
          session = null;
          clearIdleDisconnectTimer();
          pendingRequest = null;
          pendingRequests.clear();
          pushState({ state: "stopped", error: "ROOM_EXPIRED" });
        },
        onProtocolError: (frame) => {
          options.logger.warn("[remote-control] worker protocol error:", {
            code: frame.code,
            message: frame.message,
          });
        },
        onAuthRejected: () => {
          options.logger.warn("[remote-control] access key rejected by worker");
          if (session?.generation !== generation) return;
          teardownBridge("auth-rejected");
          session = null;
          clearIdleDisconnectTimer();
          clearPendingRequestTimer();
          pendingRequests.clear();
          pushState({ state: "error", error: "ACCESS_KEY_REJECTED" });
        },
        onTransportSuspended: (info) => {
          if (session?.generation !== generation) return;
          if (session.multiDevice) {
            for (const bridge of bridges.values()) {
              bridge.connected = false;
              bridge.connectedAt = null;
            }
            pushState({ state: "reconnecting", roomId });
          }
          // host socket 闪断:DO 保留房间/桥 30s,帧泵自然静默,重连成功后恢复(§3.3)。
          options.logger.warn("[remote-control] host socket suspended, reconnecting", {
            code: info.code,
            graceDeadlineAt: info.graceDeadlineAt,
          });
        },
        onClosed: (info) => {
          if (session?.generation !== generation) return;
          teardownBridge("tunnel-closed");
          clearPendingRequestTimer();
          session = null;
          clearIdleDisconnectTimer();
          pendingRequest = null;
          pendingRequests.clear();
          pushState({
            state: "stopped",
            ...(info.code === 1000 ? {} : { error: `TUNNEL_CLOSED_${info.code}` }),
          });
        },
        onBridgeBinary: (data, deviceId) => {
          if (session?.generation !== generation) return;
          const bridge = deviceId
            ? bridges.get(deviceId)
            : !session.multiDevice
              ? bridges.values().next().value
              : undefined;
          bridge?.pump.handleWsBinary(data);
        },
      },
    );

    session = {
      generation,
      roomId,
      capability,
      tunnel,
      expiresAt,
      mirrorTarget,
      multiDevice: false,
      workerBaseUrl,
      allowNewDevices: persistedConfig.allowNewDevices,
    };
    activeIdleDisconnectMs = persistedConfig.idleDisconnectMs;
    armIdleDisconnectTimer(activeIdleDisconnectMs);
    // 原入口可重试，但首次注册确认前不能显示已开始等待。
    pushState(
      restoreOnly ? { state: "reconnecting", roomId } : { state: "waiting", roomId, expiresAt },
    );
    return { success: true, roomId, pairingUrl, expiresAt };
  }

  async function restorePairing(windowId: number): Promise<void> {
    if (disposed || session || pairingOperationGeneration !== 0) return;
    // Main 只在启动主窗口已有 Host 后调用；不恢复陈旧窗口 ID 或 remote session 三元组。
    const result = await startPairing({ target: { kind: "local", windowId } }, true);
    if (
      !result.success &&
      ![
        "REMOTE_CONTROL_DISABLED",
        "REMOTE_CONTROL_NOT_LISTENING",
        "PAIRING_REQUEST_SUPERSEDED",
      ].includes(result.error)
    ) {
      options.logger.warn("[remote-control] restore failed", { error: result.error });
    }
  }

  function handleBridgeOpen(
    roomId: string,
    deviceId: string,
    resumed: boolean,
    connected = true,
    deviceName = "",
    clientKind?: RemoteControlClientKind,
  ): void {
    const current = session;
    if (!current || disposed || current.roomId !== roomId) return;
    const persisted = cachedDevices.find((device) => device.deviceId === deviceId);
    const resolvedName = persisted?.deviceName || deviceName;
    const resolvedClientKind = clientKind ?? persisted?.clientKind;
    const bridge = bridges.get(deviceId);
    if (bridge) {
      // 同设备复用 attachment；浏览器 reload 后显式重发 Initialize，避免永久排队。
      bridge.connected = connected;
      bridge.connectedAt = connected ? (bridge.connectedAt ?? now()) : null;
      // 桌面持久化名称优先于 Worker 旧元数据，防止重连后覆盖用户已保存的别名。
      if (resolvedName) bridge.deviceName = resolvedName;
      if (resolvedClientKind) bridge.clientKind = resolvedClientKind;
      clearIdleDisconnectTimer();
      void touchDeviceLastSeen(deviceId);
      try {
        if (connected)
          bridge.process.postMessage({
            type: HostMessageTypes.ResendServicePortInit,
            attachmentId: bridge.attachmentId,
          });
      } catch (error) {
        options.logger.warn("[remote-control] resend device initialization failed:", {
          deviceId,
          error,
        });
        if (current.multiDevice) {
          current.tunnel.closeBridge(deviceId);
          teardownBridge("device-init-failed", deviceId);
        } else {
          void stopPairing("device-init-failed");
          return;
        }
      }
      pushState({ state: "bridged", roomId: current.roomId });
      return;
    }
    if (bridges.size && !current.multiDevice) {
      void stopPairing("second-bridge-device");
      pushState({ state: "error", error: "ROOM_BUSY" });
      return;
    }
    const mirrorTarget = current.mirrorTarget;
    if (!mirrorTarget) {
      // fail-closed:没有镜像目标就没有 attachment 端口,桥不能悬空挂着(无任何会话数据面)。
      options.logger.error("[remote-control] bridge opened without mirror target");
      void stopPairing("mirror-target-missing");
      pushState({ state: "error", error: "MIRROR_TARGET_MISSING" });
      return;
    }
    void touchDeviceLastSeen(deviceId);
    clearIdleDisconnectTimer();
    let partialAttachment:
      | ReturnType<RemoteControlControllerOptions["attachLocalWorkspaceSessionHost"]>
      | undefined;
    try {
      // 本地工作区走 scope:{kind:"local"} 第二 attachment(与 Renderer 共存);
      // 远程工作区走既有 remote 入口,三元组全等校验不变(PROTOCOL.md §6.2)。
      const attached =
        mirrorTarget.kind === "local"
          ? options.attachLocalWorkspaceSessionHost({ windowId: mirrorTarget.windowId })
          : options.attachRemoteWorkspaceSessionHost({
              windowId: mirrorTarget.windowId,
              remoteSessionId: mirrorTarget.remoteSessionId,
              workspacePath: mirrorTarget.workspacePath,
              workspaceIdentity: mirrorTarget.workspaceIdentity,
              // attach 入口以 workspaceKey === workspaceIdentity 做 fail-closed 校验
              // (desktopRemoteSessions.ts:865-873);镜像目标恒携带 identity。
              workspaceKey: mirrorTarget.workspaceIdentity,
              clientMode: "web-remote-replayable",
            });
      partialAttachment = attached;
      const closeBridge = (code: 4003 | 1013 | 4009, reason: string): void => {
        if (session !== current || bridges.get(deviceId)?.port !== attached.port) return;
        if (code === 1013) {
          // 残帧必须随 transport 丢弃；兼容旧 Worker 也走可恢复关桥，保留房间与监听意图。
          options.logger.warn("[remote-control] bridge transport reset", { deviceId, reason });
          current.tunnel.closeBridge(deviceId, code);
          teardownBridge(reason, deviceId);
          pushState({ state: "reconnecting", roomId });
        } else if (current.multiDevice) current.tunnel.closeBridge(deviceId, code);
        else current.tunnel.close(code, reason);
      };
      const pump = createRemoteControlFramePump({
        ws: {
          sendBinary: (data) => current.tunnel.sendBridgeBinary(data, deviceId),
          close: (code, reason) =>
            closeBridge(code === 1013 ? 1013 : code === 4009 ? 4009 : 4003, reason),
        },
        port: { postMessage: (data) => attached.port.postMessage(data) },
        setTransportPaused: (paused) => {
          if (session !== current) return;
          if (!current.multiDevice) current.tunnel.setTransportPaused(paused);
          // 一台设备反压不能暂停共享 host socket；关闭其 transport，让 replayable 链路恢复。
          else if (paused) closeBridge(1013, "device-backpressure");
        },
        onViolation: (info) => {
          options.logger.warn("[remote-control] frame pump violation:", info);
        },
        onViolationLimit: () => {
          if (session !== current || bridges.get(deviceId)?.port !== attached.port) return;
          if (current.multiDevice) current.tunnel.closeBridge(deviceId);
          teardownBridge("frame-pump-violation-limit", deviceId);
          pushState(
            current.multiDevice
              ? { state: "waiting", roomId }
              : { state: "error", error: "FRAME_PROTOCOL_VIOLATION" },
          );
        },
      });
      attached.port.on("message", (event) => {
        pump.handlePortMessage(event.data);
      });
      attached.port.on("close", () => {
        // Host 侧先行关闭(session 释放/Host 退出):本地桥同步收口,避免帧泵入已死端口。
        if (session === current && bridges.get(deviceId)?.port === attached.port) {
          if (current.multiDevice) current.tunnel.closeBridge(deviceId);
          teardownBridge("host-port-closed", deviceId);
          pushState({ state: "reconnecting", roomId });
        }
      });
      bridges.set(deviceId, {
        deviceId,
        deviceName: resolvedName,
        ...(resolvedClientKind ? { clientKind: resolvedClientKind } : {}),
        connected,
        connectedAt: connected ? now() : null,
        attachmentId: attached.attachmentId,
        port: attached.port,
        process: attached.process,
        pump,
      });
      // 注册先于 start，同步到达的端口关闭/反压事件才能精确回收这台设备。
      attached.port.start();
      partialAttachment = undefined;
      options.logger.info("[remote-control] bridge attached", {
        deviceId,
        resumed,
        attachmentId: attached.attachmentId,
        mirrorKind: mirrorTarget.kind,
        remoteSessionId: mirrorTarget.kind === "remote" ? mirrorTarget.remoteSessionId : null,
      });
      pushState({ state: "bridged", roomId: current.roomId });
    } catch (error) {
      if (bridges.has(deviceId)) teardownBridge("attach-start-failed", deviceId);
      else if (partialAttachment) releasePartialRemoteAttachment(partialAttachment);
      // 四类 fail-closed code 原样映射到 UI(PROTOCOL.md §6.2)。
      const code = (error as { code?: string }).code;
      const normalized = code ?? "ATTACH_FAILED";
      options.logger.warn("[remote-control] attach remote workspace session host failed:", {
        code: normalized,
        error,
      });
      if (current.multiDevice) {
        current.tunnel.closeBridge(deviceId);
        pushState({ state: "waiting", roomId });
      } else {
        void stopPairing("attach-failed");
        pushState({ state: "error", error: normalized });
      }
    }
  }

  async function decidePairing(request: RemotePairingDecideRequest): Promise<void> {
    const current = session;
    if (!current) return;
    const customName = request.deviceName?.trim() || undefined;
    if (current.multiDevice) {
      if (!pendingRequests.delete(request.requestId)) return;
      const timer = pendingTimers.get(request.requestId);
      if (timer) clearTimeout(timer);
      pendingTimers.delete(request.requestId);
      if (request.accept && customName) {
        pendingCustomNames.set(request.requestId, customName);
      }
      current.tunnel.decide(request.requestId, request.accept, undefined, customName);
      pushState({ state: "waiting", roomId: current.roomId });
      return;
    }
    if (pendingRequest?.requestId !== request.requestId) return;
    // 同一 requestId 只生效一次(§2.2);tunnel 内部亦有幂等保护。
    pendingRequest = null;
    pendingRequests.clear();
    clearPendingRequestTimer();
    if (request.accept && customName) {
      pendingCustomNames.set(request.requestId, customName);
    }
    current.tunnel.decide(request.requestId, request.accept, undefined, customName);
    if (request.accept) {
      // accept 后等 Worker 的 bridge.open;面板保持 pairing 态。
      pushState({ state: "pairing", roomId: current.roomId });
      return;
    }
    // accept/reject/超时后 capability 均已消费,重试必须重新生成二维码(§2.2):
    // 这里立即以同目标重建房间,让面板直接回到可扫码状态。
    try {
      const result = await startPairing({ target: current.mirrorTarget });
      if (!result.success) {
        pushState({ state: "error", error: result.error });
      }
    } catch (error) {
      options.logger.warn("[remote-control] regenerate room after reject failed:", error);
      pushState({ state: "error", error: "ROOM_REGENERATION_FAILED" });
    }
  }

  async function getConfig(): Promise<RemoteControlConfig> {
    const persisted = await store.loadConfig();
    const accessKey = await store.loadAccessKey(persisted.workerBaseUrl);
    return remoteControlConfigSchema.parse({
      enabled: persisted.enabled,
      workerBaseUrl: persisted.workerBaseUrl,
      hasAccessKey: accessKey !== null,
      pairingTtlMs: persisted.pairingTtlMs,
      allowNewDevices: persisted.allowNewDevices,
      idleDisconnectMs: persisted.idleDisconnectMs,
      ...(persisted.desktopName ? { desktopName: persisted.desktopName } : {}),
    });
  }

  async function getConfigSnapshot(): Promise<RemoteControlConfigSnapshot> {
    const persistedConfig = await store.loadConfig();
    const [accessKey, persistedDevices] = await Promise.all([
      store.loadAccessKey(persistedConfig.workerBaseUrl),
      store.loadDevices(),
    ]);
    cachedDevices = persistedDevices;
    return buildRemoteControlConfigSnapshot({
      persistedConfig,
      hasAccessKey: accessKey !== null,
      defaultDesktopName: readDefaultDesktopName(),
      devices: projectDevices(persistedDevices),
      session,
      lastPairingStatePush,
      now: now(),
    });
  }

  /** 「测试连接」:Main 持接入 Key 调 Worker `POST /api/health`(§1),Renderer 不自行直连。 */
  async function testConnection(): Promise<RemoteControlTestResult> {
    const config = await getConfig();
    const [accessKey, clientId] = await Promise.all([
      store.loadAccessKey(config.workerBaseUrl),
      loadOrCreateClientId(),
    ]);
    return testRemoteControlWorkerConnection({
      config,
      accessKey,
      clientId,
      now,
      fetchHealth: options.fetchHealth,
    });
  }

  async function updateGateway(
    request: RemoteControlGatewayUpdateRequest,
  ): Promise<RemoteControlGatewayUpdateResult> {
    const config = await getConfig();
    const accessKey = await store.loadAccessKey(config.workerBaseUrl);
    return executeRemoteControlGatewayUpdate({
      action: request.action,
      config,
      accessKey,
      fetchGateway: options.fetchGateway,
      fetchReleaseFeed: options.fetchReleaseFeed,
    });
  }

  async function setConfig(
    request: RemoteControlConfigSetRequest,
  ): Promise<RemoteControlConfigSetResult> {
    const persisted = await store.loadConfig();
    const patch = resolveRemoteControlConfigPatch(request, persisted);
    if (!patch.ok) return { success: false, error: patch.error };
    const next = patch.next;
    await store.saveConfig(next, persisted.workerBaseUrl, patch.accessKey);
    const activeSession = session;
    if (activeSession) {
      activeSession.allowNewDevices = next.allowNewDevices;
      activeIdleDisconnectMs = next.idleDisconnectMs;
      if (!disposed && ![...bridges.values()].some((bridge) => bridge.connected)) {
        armIdleDisconnectTimer(activeIdleDisconnectMs);
      }
    }
    // 设置禁用后立即断开出站且不再重连(验收 specs/mobile-remote-control-cf-workers.md:88)。
    if (!next.enabled) {
      await stopPairing("remote-control-disabled");
    } else if (next.workerBaseUrl !== persisted.workerBaseUrl || patch.accessKey !== undefined) {
      // 新地址可能缺 Key，同地址换 Key 又会命中刷新分支；先作废旧启动和房间再检查新配置。
      const generation = ++pairingOperationGeneration;
      if (activeSession) {
        await stopPairingInternal("transport-changed", false);
        if (!disposed && generation === pairingOperationGeneration) {
          await startPairing({ target: activeSession.mirrorTarget });
        }
      }
    } else if (activeSession && next.desktopName !== persisted.desktopName) {
      activeSession.tunnel.updateDesktopName?.(next.desktopName);
    }
    return { success: true };
  }

  /** 桌面退出/禁用:主动关闭房间并断开出站(方案 §桌面端改动 4);尽力而为不阻塞退出。 */
  function dispose(reason: string): Promise<void> {
    if (disposed) return store.flush();
    disposed = true;
    pairingOperationGeneration += 1;
    clearPendingRequestTimer();
    clearIdleDisconnectTimer();
    pendingRequest = null;
    pendingRequests.clear();
    // disposed 已置位,teardownBridge 内的空闲定时器重新布防会被短路。
    teardownBridge(reason);
    // stopRoom 先发 room.stop 再关闭(一条 WS RTT 内生效,§4.3.3);全部为同步尽力发送。
    try {
      session?.tunnel.stopRoom();
    } catch {
      // 退出路径上的发送失败不阻塞 quit。
    }
    session = null;
    activeIdleDisconnectMs = 0;
    // 退出不等于用户停止；保留监听意图，并让应用现有退出屏障等待已接受的授权写入。
    return store.flush();
  }

  return {
    startPairing,
    restorePairing,
    stopPairing,
    decidePairing,
    refreshDevices,
    renameDevice,
    disconnectDevice,
    revokeDevice,
    getConfig,
    getConfigSnapshot,
    testConnection,
    updateGateway,
    setConfig,
    dispose,
    /** 诊断/测试用。 */
    getActiveState(): {
      hasSession: boolean;
      hasBridge: boolean;
      pendingRequestId: string | null;
    } {
      return {
        hasSession: session !== null,
        hasBridge: bridges.size > 0,
        pendingRequestId:
          pendingRequests.values().next().value?.requestId ?? pendingRequest?.requestId ?? null,
      };
    },
  };
}
