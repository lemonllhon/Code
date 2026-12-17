/* 自建远控网关密码学、常量时间鉴权、设备名派生与严格 SemVer 比较纯函数（无外部网络/磁盘 IO）。 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import {
  ACCESS_KEY_HEADERS,
  CREDENTIAL_RANDOM_BYTES,
  MAX_DEVICES_PER_ROOM,
  MIN_ACCESS_KEY_LENGTH,
  type RelayClientKind,
  type RelayDeviceRecord,
} from "./relayTypes.js";

const CONTROL_CHARS = /\p{Cc}/gu;
const SEMVER_EXACT_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function generateToken(byteLength: number = CREDENTIAL_RANDOM_BYTES): string {
  return randomBytes(byteLength).toString("base64url");
}

export function sha256Base64url(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("base64url");
}

export function sha256Hex(input: Uint8Array | string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * 等长 + 双 HMAC 常量时间比较（契约 §1.1/§4.3.4）：
 * 使用一次性随机 256-bit 密钥分别计算两侧 HMAC-SHA256 并逐字节异或，杜绝时序侧信道。
 */
export function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  const key = randomBytes(32);
  const leftDigest = createHmac("sha256", key).update(left, "utf8").digest();
  const rightDigest = createHmac("sha256", key).update(right, "utf8").digest();
  let diff = 0;
  for (let i = 0; i < leftDigest.length; i += 1) {
    diff |= (leftDigest[i] ?? 0) ^ (rightDigest[i] ?? 0);
  }
  return diff === 0;
}

export function normalizeAccessKey(value: string | null | undefined): string {
  return (value ?? "").trim();
}

export function isConfiguredAccessKeyValid(value: string | null | undefined): boolean {
  return normalizeAccessKey(value).length >= MIN_ACCESS_KEY_LENGTH;
}

/**
 * 校验自建网关的接入 Key 请求头（双读 x-lcode-remote-access-key 与旧版 x-zcode-remote-access-key）；
 * 未配置合法 REMOTE_ACCESS_KEY（< 32 字符）时一律 Fail-Closed 返回 false。
 */
export function verifyAccessKeyFromHeaders(
  headers: IncomingHttpHeaders,
  configuredAccessKey: string | undefined,
): boolean {
  const expected = normalizeAccessKey(configuredAccessKey);
  if (expected.length < MIN_ACCESS_KEY_LENGTH) return false;
  for (const headerName of ACCESS_KEY_HEADERS) {
    const rawValue = headers[headerName];
    const candidate = Array.isArray(rawValue) ? rawValue[0] : rawValue;
    const presented = normalizeAccessKey(candidate);
    if (presented && constantTimeEqual(presented, expected)) {
      return true;
    }
  }
  return false;
}

export type CapabilityAttemptOutcome = "ok" | "invalid" | "consumed" | "expired";

export function attemptCapability(
  state: { capHash: string | null; expiresAt: number | null },
  token: string | null,
  now: number,
): CapabilityAttemptOutcome {
  if (!token) return "invalid";
  const stored = state.capHash;
  if (stored === null) return "consumed";
  if (state.expiresAt === null || now >= state.expiresAt) {
    state.capHash = null;
    return "expired";
  }
  const hash = sha256Base64url(token);
  if (!constantTimeEqual(hash, stored)) return "invalid";
  state.capHash = null;
  return "ok";
}

export function verifyDeviceCredential(
  devices: RelayDeviceRecord[],
  credential: string | null,
  now: number,
): { ok: true; device: RelayDeviceRecord } | { ok: false } {
  if (!credential) return { ok: false };
  const hash = sha256Base64url(credential);
  for (const device of devices) {
    if (constantTimeEqual(hash, device.credHash)) {
      device.lastSeenAt = now;
      return { ok: true, device };
    }
  }
  return { ok: false };
}

export function registerDevice(
  devices: RelayDeviceRecord[],
  record: RelayDeviceRecord,
): RelayDeviceRecord {
  const existingIndex = devices.findIndex((item) => item.deviceId === record.deviceId);
  if (existingIndex >= 0) {
    devices[existingIndex] = record;
    return record;
  }
  if (devices.length >= MAX_DEVICES_PER_ROOM) {
    let oldest = 0;
    for (let i = 1; i < devices.length; i += 1) {
      if ((devices[i]?.grantedAt ?? 0) < (devices[oldest]?.grantedAt ?? 0)) oldest = i;
    }
    devices.splice(oldest, 1);
  }
  devices.push(record);
  return record;
}

export function sanitizeText(input: string, maxLength: number): string {
  return input.replace(CONTROL_CHARS, "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export function sanitizeDesktopName(value: unknown): string | undefined {
  return typeof value === "string" ? sanitizeText(value, 64) || undefined : undefined;
}

export function normalizeClientKind(value: unknown): RelayClientKind | undefined {
  return value === "llink" ||
    value === "mobile-browser" ||
    value === "desktop-browser" ||
    value === "unknown"
    ? value
    : undefined;
}

export function validateDeviceSeed(raw: unknown, grantedAt: number): RelayDeviceRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Record<string, unknown>;
  const deviceId = typeof candidate.deviceId === "string" ? candidate.deviceId.slice(0, 128) : "";
  const credHash = typeof candidate.credHash === "string" ? candidate.credHash.slice(0, 128) : "";
  if (!deviceId || !credHash) return null;
  const deviceName =
    sanitizeText(typeof candidate.deviceName === "string" ? candidate.deviceName : "", 64) ||
    "Device";
  const clientKind = normalizeClientKind(candidate.clientKind);
  return {
    deviceId,
    deviceName,
    credHash,
    grantedAt,
    lastSeenAt: null,
    ...(clientKind ? { clientKind } : {}),
  };
}

export function deriveClientKind(ua: string): RelayClientKind {
  const raw = sanitizeText(ua, 256);
  if (!raw) return "unknown";
  if (/LLink\//i.test(raw)) return "llink";
  if (/iPhone|iPad|Android|HarmonyOS|OpenHarmony|Mobile|MicroMessenger/i.test(raw)) {
    return "mobile-browser";
  }
  if (/Windows|Mac OS X|Macintosh|Linux|CrOS/i.test(raw)) {
    return "desktop-browser";
  }
  return "unknown";
}

export function deriveDeviceName(ua: string): string {
  const raw = sanitizeText(ua, 256);
  if (!raw) return "Unknown device";
  const platform = /HarmonyOS|OpenHarmony/i.test(raw)
    ? "HarmonyOS"
    : /iPhone/i.test(raw)
      ? "iPhone"
      : /iPad/i.test(raw)
        ? "iPad"
        : /Android/i.test(raw)
          ? "Android"
          : /CrOS/i.test(raw)
            ? "ChromeOS"
            : /Windows/i.test(raw)
              ? "Windows"
              : /Mac OS X|Macintosh/i.test(raw)
                ? "macOS"
                : /Linux/i.test(raw)
                  ? "Linux"
                  : "";
  const browser = /LLink\//i.test(raw)
    ? "LLink"
    : /MicroMessenger/i.test(raw)
      ? "WeChat"
      : /EdgiOS|Edg\//i.test(raw)
        ? "Edge"
        : /FxiOS|Firefox/i.test(raw)
          ? "Firefox"
          : /CriOS|Chromium|Chrome/i.test(raw)
            ? "Chrome"
            : /Safari/i.test(raw)
              ? "Safari"
              : "";
  const name = [platform, browser].filter(Boolean).join(" · ");
  return (name || raw.slice(0, 32)).slice(0, 64) || "Unknown device";
}

export function isValidSemver(version: string): boolean {
  return SEMVER_EXACT_PATTERN.test(version.trim());
}

/** 严格 SemVer 2.0 比较：left > right 返回 1，相等返回 0，left < right 返回 -1；任一非法抛错。 */
export function compareSemver(left: string, right: string): -1 | 0 | 1 {
  const leftMatch = SEMVER_EXACT_PATTERN.exec(left.trim());
  const rightMatch = SEMVER_EXACT_PATTERN.exec(right.trim());
  if (!leftMatch || !rightMatch) {
    throw new Error(`Invalid semver comparison: ${left} vs ${right}`);
  }
  for (let i = 1; i <= 3; i += 1) {
    const a = Number(leftMatch[i]);
    const b = Number(rightMatch[i]);
    if (a !== b) return a > b ? 1 : -1;
  }
  const preA = leftMatch[4];
  const preB = rightMatch[4];
  if (!preA && !preB) return 0;
  if (!preA) return 1;
  if (!preB) return -1;
  const partsA = preA.split(".");
  const partsB = preB.split(".");
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const segA = partsA[i];
    const segB = partsB[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    if (segA === segB) continue;
    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;
    if (numA !== null && numB !== null) return numA > numB ? 1 : -1;
    if (numA !== null) return -1;
    if (numB !== null) return 1;
    return segA > segB ? 1 : -1;
  }
  return 0;
}
