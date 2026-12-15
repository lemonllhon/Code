import { hostname } from "node:os";
import {
  REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH,
  type RemoteControlClientKind,
  type RemoteControlPairingAcceptedFrame,
} from "@lcode/shared";

export interface RemoteControlTunnelLiveDevice {
  deviceId: string;
  credHash: string;
  deviceName: string;
  clientKind?: RemoteControlClientKind;
}

export function sanitizeDesktopDisplayName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return (
    raw
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
      .trim()
      .slice(0, REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH)
      .replace(/[\uD800-\uDBFF]$/u, "")
      .trimEnd() || undefined
  );
}

export function readDefaultDesktopName(): string | undefined {
  try {
    return sanitizeDesktopDisplayName(hostname());
  } catch {
    return undefined;
  }
}

export function isTransientRegistrationFailure(code: number, upgradeRejected: boolean): boolean {
  if (upgradeRejected) {
    return (
      code === 408 || code === 429 || (code >= 500 && code <= 599 && code !== 501 && code !== 505)
    );
  }
  return [1001, 1006, 1011, 1012, 1013, 1014, 4001].includes(code);
}

/** 会话中途新配对设备入本地设备表（保持 64 上限且不挤掉活桥凭据），供重连 room.create 补发。 */
export function mergeAcceptedLiveDevice(
  liveDevices: RemoteControlTunnelLiveDevice[],
  bridgeDevices: ReadonlySet<string>,
  frame: RemoteControlPairingAcceptedFrame,
): void {
  if (liveDevices.some((device) => device.deviceId === frame.deviceId)) return;
  if (liveDevices.length >= 64) {
    const index = liveDevices.findLastIndex((device) => !bridgeDevices.has(device.deviceId));
    if (index >= 0) liveDevices.splice(index, 1);
  }
  liveDevices.push({
    deviceId: frame.deviceId,
    credHash: frame.credHash,
    deviceName: frame.deviceName,
    ...(frame.clientKind ? { clientKind: frame.clientKind } : {}),
  });
}

/** 构造 /connect/host 升级请求头（接入 Key 仅自建服务携带）。 */
export function buildHostUpgradeHeaders(params: {
  clientId: string;
  hostToken: string;
  accessKey?: string;
}): Record<string, string> {
  return {
    "x-lcode-client-id": params.clientId,
    "x-lcode-host-token": params.hostToken,
    ...(params.accessKey ? { "x-lcode-remote-access-key": params.accessKey } : {}),
  };
}

/** 判断 close code 是否属于终态关闭（不再在宽限窗口内重连）。 */
export function isPermanentHostTunnelClose(code: number): boolean {
  return (
    code === 1000 ||
    code === 4002 ||
    code === 4003 ||
    code === 4004 ||
    code === 4005 ||
    code === 4006 ||
    code === 4007 ||
    code === 4008
  );
}
