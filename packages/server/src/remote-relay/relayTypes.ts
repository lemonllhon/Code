/* 自建 Docker 远控网关共享常量与类型契约（对齐 cfworker-remote/PROTOCOL.md §1–§14 与 specs/self-hosted-remote-relay.md）。 */

export const PROTO_VERSION = 1;
export const MIN_ACCESS_KEY_LENGTH = 32;
export const CREDENTIAL_RANDOM_BYTES = 32;
export const DEFAULT_PAIRING_TTL_MS = 300_000;
export const MAX_PAIRING_FAILURES = 5;
export const MAX_DEVICES_PER_ROOM = 64;
export const MAX_BRIDGE_FRAME_BYTES = 1024 * 1024;
export const MAX_CONTROL_FRAME_BYTES = 64 * 1024;
export const MAX_UPLOAD_BUNDLE_BYTES = 64 * 1024 * 1024;
export const MAX_EXTRACTED_BUNDLE_BYTES = 256 * 1024 * 1024;
export const MAX_BUFFERED_FRAMES_TO_PHONE = 32;
export const MAX_BUFFERED_BYTES_TO_PHONE = 256 * 1024;

export const HEARTBEAT_TIMEOUT_MS = 75_000;
export const HOST_GRACE_MS = 30_000;
export const DATA_GRACE_MS = 60_000;
export const PAIRING_DECISION_DEADLINE_MS = 120_000;
export const UNCREATED_HOST_AUTH_TTL_MS = 60_000;
export const PING_PERSIST_MIN_INTERVAL_MS = 15_000;
export const DEFAULT_IDLE_DRAIN_QUIET_MS = 15_000;
export const DEFAULT_AUTO_UPDATE_INTERVAL_MS = 30 * 60 * 1000;
export const DEFAULT_RELAY_UPDATE_ORIGIN = "https://code.lemon.vin";

/** 工作子进程请求守护父进程立即切换到 current.json 新版本的专用退出码。 */
export const EXIT_CODE_RELOAD = 75;

export const CLOSE_NORMAL = 1000;
export const CLOSE_SERVICE_RESTART = 1012;
export const CLOSE_TRY_AGAIN_LATER = 1013;
export const CLOSE_HEARTBEAT_TIMEOUT = 4001;
export const CLOSE_AUTH_FAILED = 4002;
export const CLOSE_PROTOCOL_VIOLATION = 4003;
export const CLOSE_ROOM_MISSING = 4004;
export const CLOSE_ROOM_EXPIRED = 4005;
export const CLOSE_ROOM_INVALIDATED = 4006;
export const CLOSE_STOPPED_OR_REVOKED = 4007;
export const CLOSE_ROOM_BUSY = 4008;
export const CLOSE_DISCONNECTED_BY_DESKTOP = 4009;

export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const HOST_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const BASE64URL_256_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const ACCESS_KEY_HEADERS = [
  "x-lcode-remote-access-key",
  "x-zcode-remote-access-key",
] as const;

export type RelayClientKind = "llink" | "mobile-browser" | "desktop-browser" | "unknown";

export interface RelayLogger {
  info: (message: string, meta?: Record<string, string | number | boolean | null>) => void;
  warn: (message: string, meta?: Record<string, string | number | boolean | null>) => void;
  error: (message: string, meta?: Record<string, string | number | boolean | null>) => void;
}

export interface RelayDeviceRecord {
  deviceId: string;
  deviceName: string;
  credHash: string;
  grantedAt: number;
  lastSeenAt: number | null;
  clientKind?: RelayClientKind;
}

export interface RelayPendingPairing {
  requestId: string;
  deviceName: string;
  ua: string;
  clientKind?: RelayClientKind;
  deadlineAt: number;
}

export interface RelayBridgeRecord {
  deviceId: string;
  dataGen: number;
  lastSeen: number | null;
  graceUntil: number | null;
}

export interface RelayMultiRoomRecord {
  mode: "multi";
  multiDevice: true;
  persistentRoom?: true;
  desktopName?: string;
  roomId: string;
  capHash: string;
  expiresAt: number;
  devices: RelayDeviceRecord[];
  pendingRequests: RelayPendingPairing[];
  bridges: RelayBridgeRecord[];
  hostGen: number;
  hostLastSeen: number | null;
  hostGraceUntil: number | null;
  failCount: number;
}

export interface RelayLegacyRoomRecord {
  mode: "legacy";
  roomId: string;
  desktopName?: string;
  state: "waiting" | "pairing" | "bridged";
  capHash: string | null;
  expiresAt: number | null;
  failCount: number;
  devices: RelayDeviceRecord[];
  pending: { requestId: string; deviceName: string; ua: string } | null;
  bridge: { deviceId: string } | null;
  hostLastSeen: number | null;
  dataLastSeen: number | null;
  hostGraceUntil: number | null;
  dataGraceUntil: number | null;
  hostGen: number;
  dataGen: number;
}

export type RelayStoredRoomRecord = RelayMultiRoomRecord | RelayLegacyRoomRecord;

export interface RelayBundleMeta {
  schemaVersion: 1;
  version: string;
  proto: number;
  serverRuntimeSha256: string;
  webAssetsSha256: string;
}

export interface RelayReleaseManifest extends RelayBundleMeta {
  bundleFileName: string;
  bundleSha256: string;
  bundleSize: number;
  bundleUrl?: string;
}

export type RelayUpdateState =
  | "idle"
  | "checking"
  | "downloading"
  | "applying"
  | "pending_idle"
  | "error";

export interface RelayUpdateStatusSnapshot {
  supported: boolean;
  autoUpdate: boolean;
  feedOrigin: string;
  state: RelayUpdateState;
  targetVersion: string | null;
  pendingRestartVersion: string | null;
  lastCheckedAt: number | null;
  lastError: string | null;
}

export interface RelayHealthResponsePayload {
  ok: true;
  authMode: "access-key" | "public-rate-limited";
  gatewayMode: "relay-only" | "official";
  selfHosted: boolean;
  serverVersion: string;
  webAssetsVersion: string;
  proto: number;
  activeBridges: number;
  update: RelayUpdateStatusSnapshot;
}
