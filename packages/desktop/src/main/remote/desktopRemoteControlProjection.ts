import {
  buildRemotePairingUrl,
  DEFAULT_REMOTE_CONTROL_WORKER_BASE_URL,
  HostMessageTypes,
  isDefaultRemoteControlWorkerBaseUrl,
  normalizeRemoteControlWorkerBaseUrl,
  remoteControlConfigSchema,
  remoteControlDisplayNameSchema,
  remotePairingStatePushSchema,
  type RemoteControlClientKind,
  type RemoteControlConfig,
  type RemoteControlConfigSetRequest,
  type RemoteControlConfigSnapshot,
  type RemoteControlDevice,
  type RemoteControlPersistedDevice,
  type RemoteControlTestResult,
  type RemotePairingStatePush,
} from "@lcode/shared";
import { buildEnrichedHealthTestResult } from "./desktopRemoteControlGatewayUpdate.js";

export interface RemoteControlBridgeProjectionEntry {
  deviceId: string;
  deviceName: string;
  clientKind?: RemoteControlClientKind;
  connected: boolean;
  connectedAt: number | null;
}

export interface RemoteControlPendingProjectionEntry {
  requestId: string;
  deviceName: string;
  clientKind?: RemoteControlClientKind;
  ua: string;
}

const DEVICE_STATUS_ORDER = { online: 0, reconnecting: 1, offline: 2 } as const;

/** 将持久化授权设备表与活桥状态合并为按「在线→重连→离线」排序的权威投影。 */
export function projectRemoteControlDevices(
  persisted: RemoteControlPersistedDevice[],
  bridges: ReadonlyMap<string, RemoteControlBridgeProjectionEntry>,
): RemoteControlDevice[] {
  const projected: RemoteControlDevice[] = persisted.map((device) => {
    const bridge = bridges.get(device.deviceId);
    const status = bridge ? (bridge.connected ? "online" : "reconnecting") : "offline";
    const clientKind = bridge?.clientKind ?? device.clientKind;
    return {
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      ...(clientKind ? { clientKind } : {}),
      grantedAt: device.grantedAt,
      lastSeenAt: device.lastSeenAt,
      status,
      connectedAt: bridge?.connected ? bridge.connectedAt : null,
    };
  });
  return projected.sort(
    (a, b) =>
      DEVICE_STATUS_ORDER[a.status ?? "offline"] - DEVICE_STATUS_ORDER[b.status ?? "offline"] ||
      (b.connectedAt ?? 0) - (a.connectedAt ?? 0) ||
      b.lastSeenAt - a.lastSeenAt,
  );
}

/** 构造经过 schema 校验的配对状态广播负载（合并多设备在线列表与已授权设备权威投影）。 */
export function buildRemotePairingStatePush(params: {
  state: RemotePairingStatePush;
  session: { roomId: string; expiresAt: number | null; multiDevice: boolean } | null;
  cachedDevices: RemoteControlPersistedDevice[];
  bridges: ReadonlyMap<string, RemoteControlBridgeProjectionEntry>;
  pendingRequests: ReadonlyMap<string, RemoteControlPendingProjectionEntry>;
}): RemotePairingStatePush {
  const devices = projectRemoteControlDevices(params.cachedDevices, params.bridges);
  let nextState = params.state;
  if (params.session?.multiDevice && !["stopped", "error"].includes(nextState.state)) {
    const pendingDevices = [...params.pendingRequests.values()].map(
      ({ requestId, deviceName, clientKind, ua }) => ({
        requestId,
        deviceName,
        ...(clientKind ? { clientKind } : {}),
        ua,
      }),
    );
    const connections = [...params.bridges.values()].map(
      ({ deviceId, deviceName, clientKind, connected, connectedAt }) => {
        const persisted = params.cachedDevices.find((device) => device.deviceId === deviceId);
        return {
          deviceId,
          deviceName: persisted?.deviceName || deviceName,
          ...(clientKind ? { clientKind } : {}),
          connected,
          connectedAt: connected ? connectedAt : null,
        };
      },
    );
    nextState = {
      ...nextState,
      roomId: params.session.roomId,
      expiresAt: params.session.expiresAt,
      multiDevice: true,
      pendingDevices,
      pendingDevice: pendingDevices[0],
      connections,
      devices,
      state: connections.some((device) => device.connected)
        ? "bridged"
        : pendingDevices.length
          ? "pairing"
          : connections.length
            ? "reconnecting"
            : "waiting",
    };
  } else if (params.session) {
    nextState = { ...nextState, multiDevice: false, devices };
  } else {
    nextState = { ...nextState, devices };
  }
  return remotePairingStatePushSchema.parse(nextState);
}

/** 组装 config-get 返回的配置 + 实时设备投影 + 配对快照。 */
export function buildRemoteControlConfigSnapshot(params: {
  persistedConfig: {
    enabled: boolean;
    workerBaseUrl: string;
    pairingTtlMs: number;
    allowNewDevices: boolean;
    idleDisconnectMs: number;
    desktopName?: string;
  };
  hasAccessKey: boolean;
  defaultDesktopName?: string;
  devices: RemoteControlDevice[];
  session: {
    workerBaseUrl: string;
    roomId: string;
    capability: string;
    expiresAt: number | null;
    multiDevice: boolean;
  } | null;
  lastPairingStatePush: RemotePairingStatePush | null;
  now: number;
}): RemoteControlConfigSnapshot {
  const config = remoteControlConfigSchema.parse({
    enabled: params.persistedConfig.enabled,
    workerBaseUrl: params.persistedConfig.workerBaseUrl,
    hasAccessKey: params.hasAccessKey,
    pairingTtlMs: params.persistedConfig.pairingTtlMs,
    allowNewDevices: params.persistedConfig.allowNewDevices,
    idleDisconnectMs: params.persistedConfig.idleDisconnectMs,
    ...(params.persistedConfig.desktopName
      ? { desktopName: params.persistedConfig.desktopName }
      : {}),
  });
  const pairingUrl =
    params.session &&
    params.session.workerBaseUrl === config.workerBaseUrl &&
    (params.session.multiDevice
      ? params.session.expiresAt !== null && params.session.expiresAt > params.now
      : params.lastPairingStatePush?.state === "waiting")
      ? buildRemotePairingUrl({
          workerBaseUrl: config.workerBaseUrl,
          roomId: params.session.roomId,
          capability: params.session.capability,
        })
      : null;
  const pairing = params.lastPairingStatePush
    ? { ...params.lastPairingStatePush, devices: params.devices }
    : { state: "stopped" as const, devices: params.devices };
  return {
    ...config,
    ...(params.defaultDesktopName ? { defaultDesktopName: params.defaultDesktopName } : {}),
    devices: params.devices,
    pairing,
    pairingUrl,
  };
}

/** 校验并归一化桌面显示名称补丁：空串清空（回落 hostname），非法字符拒绝。 */
export function normalizeDesktopNamePatch(
  requested: string | undefined,
  current: string | undefined,
): { ok: true; value: string | undefined } | { ok: false; error: "DESKTOP_NAME_INVALID" } {
  if (requested === undefined) return { ok: true, value: current };
  const trimmed = requested.trim();
  if (!trimmed) return { ok: true, value: undefined };
  const parsed = remoteControlDisplayNameSchema.safeParse(trimmed);
  if (!parsed.success) return { ok: false, error: "DESKTOP_NAME_INVALID" };
  return { ok: true, value: parsed.data };
}

/** 校验并合并 config-set 请求，返回落盘配置与可选规范化 accessKey。 */
export function resolveRemoteControlConfigPatch(
  request: RemoteControlConfigSetRequest,
  persisted: {
    enabled: boolean;
    workerBaseUrl: string;
    pairingTtlMs: number;
    allowNewDevices: boolean;
    idleDisconnectMs: number;
    desktopName?: string;
  },
):
  | {
      ok: true;
      next: {
        enabled: boolean;
        workerBaseUrl: string;
        pairingTtlMs: number;
        allowNewDevices: boolean;
        idleDisconnectMs: number;
        desktopName?: string;
      };
      accessKey?: string;
    }
  | {
      ok: false;
      error: "WORKER_BASE_URL_INVALID" | "DESKTOP_NAME_INVALID" | "ACCESS_KEY_INVALID";
    } {
  let requestedWorkerBaseUrl: string | undefined;
  if (request.workerBaseUrl !== undefined) {
    requestedWorkerBaseUrl = request.workerBaseUrl.trim()
      ? (normalizeRemoteControlWorkerBaseUrl(request.workerBaseUrl) ?? undefined)
      : DEFAULT_REMOTE_CONTROL_WORKER_BASE_URL;
    if (!requestedWorkerBaseUrl) return { ok: false, error: "WORKER_BASE_URL_INVALID" };
  }
  const desktopNameResult = normalizeDesktopNamePatch(request.desktopName, persisted.desktopName);
  if (!desktopNameResult.ok) return { ok: false, error: desktopNameResult.error };
  let normalizedAccessKey: string | undefined;
  if (request.accessKey !== undefined) {
    const accessKey = request.accessKey.trim();
    if (accessKey.length < 32) return { ok: false, error: "ACCESS_KEY_INVALID" };
    normalizedAccessKey = accessKey;
  }
  return {
    ok: true,
    next: {
      enabled: request.enabled ?? persisted.enabled,
      workerBaseUrl: requestedWorkerBaseUrl ?? persisted.workerBaseUrl,
      pairingTtlMs: request.pairingTtlMs ?? persisted.pairingTtlMs,
      allowNewDevices: request.allowNewDevices ?? persisted.allowNewDevices,
      idleDisconnectMs: request.idleDisconnectMs ?? persisted.idleDisconnectMs,
      ...(desktopNameResult.value ? { desktopName: desktopNameResult.value } : {}),
    },
    ...(normalizedAccessKey !== undefined ? { accessKey: normalizedAccessKey } : {}),
  };
}

/** attach 成功后端口启动失败时安全回收未登记的 Host attachment。 */
export function releasePartialRemoteAttachment(partial: {
  attachmentId: string;
  process: { postMessage(message: Record<string, unknown>): void };
  port: { close(): void };
}): void {
  try {
    partial.process.postMessage({
      type: HostMessageTypes.DetachServicePort,
      attachmentId: partial.attachmentId,
    });
  } catch (detachError) {
    // Host 进程已退出时无法再投递 detach 消息，忽略异常继续关闭本地端口。
    void detachError;
  }
  try {
    partial.port.close();
  } catch (closeError) {
    // 端口已提前关闭时再次 close 属于幂等清理，可安全忽略。
    void closeError;
  }
}

/** 「测试连接」:Main 持可选接入 Key 调 Worker `POST /api/health`(§1)。 */
export async function testRemoteControlWorkerConnection(params: {
  config: RemoteControlConfig;
  accessKey: string | null;
  clientId: string;
  now: () => number;
  fetchHealth?: (
    url: string,
    init: { method: "POST"; headers: Record<string, string>; signal: AbortSignal },
  ) => Promise<{ ok: boolean; status: number; json?: () => Promise<unknown> }>;
}): Promise<RemoteControlTestResult> {
  if (!params.config.enabled) return { success: false, error: "DISABLED" };
  const base = normalizeRemoteControlWorkerBaseUrl(params.config.workerBaseUrl);
  if (!base) return { success: false, error: "WORKER_BASE_URL_INVALID" };
  const managedService = isDefaultRemoteControlWorkerBaseUrl(base);
  if (!managedService && !params.accessKey) return { success: false, error: "ACCESS_KEY_MISSING" };
  const startedAt = params.now();
  try {
    const fetchHealth =
      params.fetchHealth ?? ((url, init) => fetch(url, { ...init, redirect: "error" }));
    const response = await fetchHealth(`${base}/api/health`, {
      method: "POST",
      headers: {
        "x-lcode-client-id": params.clientId,
        ...(params.accessKey ? { "x-lcode-remote-access-key": params.accessKey } : {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    const latencyMs = Math.max(0, params.now() - startedAt);
    if (response.ok) {
      if (typeof response.json === "function") {
        const body = await response.json().catch(() => null);
        return buildEnrichedHealthTestResult({ latencyMs, managedService, body });
      }
      return { success: true, latencyMs };
    }
    if (response.status === 401) return { success: false, error: "AUTH_REJECTED", latencyMs };
    return { success: false, error: `HTTP_${response.status}`, latencyMs };
  } catch (error) {
    return {
      success: false,
      error: `NETWORK:${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
