import type { PairingFailureKey } from "./pairingFrames.js";

// 配对页位于 LCodeIntlProvider 之外(services 尚未建立),用 navigator.language 分流中英文。
export const PAIRING_COPY = {
  "zh-CN": {
    documentTitle: "LCode 远程配对",
    connecting: "正在连接配对通道…",
    waitingTitle: "等待桌面确认",
    waitingHint: "请在桌面端「远程控制」面板选择“允许此设备”。",
    bridgingTitle: "双方授权完成,正在接入工作区…",
    failedTitle: "配对失败",
    staleLinkHint: "请在桌面端重新生成配对链接(扫码或复制链接)后再试。",
    retryHint: "可点击重试;若仍失败,请在桌面端重新生成配对链接。",
    rememberedRetryHint: "请在桌面开启远程控制后，从原入口重试，无需重新扫码。",
    retry: "重试",
  },
  "en-US": {
    documentTitle: "LCode Remote Pairing",
    connecting: "Connecting to the pairing channel…",
    waitingTitle: "Waiting for desktop confirmation",
    waitingHint: "Choose “Allow this device” in the desktop Remote Control panel.",
    bridgingTitle: "Authorized. Connecting to your workspace…",
    failedTitle: "Pairing failed",
    staleLinkHint:
      "Generate a new pairing link (QR code or copied URL) on the desktop and try again.",
    retryHint: "You can retry; if it keeps failing, generate a new pairing link on the desktop.",
    rememberedRetryHint:
      "Enable Remote Control on the desktop, then retry this address. No new QR scan is needed.",
    retry: "Retry",
  },
} as const;

export type PairingLocale = keyof typeof PAIRING_COPY;

export const FAILURE_COPY: Record<PairingFailureKey, Record<PairingLocale, string>> = {
  network: { "zh-CN": "网络连接失败。", "en-US": "Network connection failed." },
  timeout: { "zh-CN": "等待超时。", "en-US": "Timed out while waiting." },
  auth: {
    "zh-CN": "配对凭据无效、已被使用或已过期。",
    "en-US": "The pairing credential is invalid, already used, or expired.",
  },
  protocol: { "zh-CN": "连接出现协议违规。", "en-US": "A protocol violation occurred." },
  "room-missing": {
    "zh-CN": "配对房间不存在,链接可能已失效。",
    "en-US": "The pairing room does not exist; the link may be stale.",
  },
  expired: { "zh-CN": "配对链接已过期。", "en-US": "The pairing link has expired." },
  invalidated: {
    "zh-CN": "多次配对失败,房间已作废。",
    "en-US": "Too many failed attempts; the room was invalidated.",
  },
  stopped: {
    "zh-CN": "桌面已停止远程控制,或此设备已被吊销。",
    "en-US": "Remote control was stopped on the desktop, or this device was revoked.",
  },
  revoked: {
    "zh-CN": "此设备的授权已被桌面撤销，请重新配对。",
    "en-US": "The desktop revoked this device. Pair it again to reconnect.",
  },
  disconnected: {
    "zh-CN": "桌面端已主动断开此次连接。",
    "en-US": "The desktop disconnected this session.",
  },
  replaced: {
    "zh-CN": "此设备已在其他标签页或新连接中接管。",
    "en-US": "This device connected from another tab or session.",
  },
  busy: {
    "zh-CN": "连接暂时被占用，请稍后重试。",
    "en-US": "This connection is temporarily busy. Please try again shortly.",
  },
  heartbeat: { "zh-CN": "连接心跳超时。", "en-US": "The connection heartbeat timed out." },
  "bridge-timeout": {
    "zh-CN": "建立数据通道超时。",
    "en-US": "Timed out while establishing the data bridge.",
  },
  "invalid-link": {
    "zh-CN": "配对链接缺少有效凭据。",
    "en-US": "This pairing link is missing a valid credential.",
  },
  rejected: { "zh-CN": "桌面端拒绝了本次配对。", "en-US": "The desktop rejected this pairing." },
  "worker-error": {
    "zh-CN": "配对服务返回错误。",
    "en-US": "The pairing service returned an error.",
  },
};

export function resolvePairingLocale(): PairingLocale {
  return /^zh\b/i.test(navigator.language) ? "zh-CN" : "en-US";
}
