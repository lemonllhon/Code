/* 远程控制设备投影、设备管理操作与配置快照协议契约(cfworker-remote/PROTOCOL.md §6.3/§12)。 */
import { z } from "zod";
import {
  REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH,
  remoteControlDisplayNameSchema,
} from "./remoteControlDisplayName.js";
import { nonEmptyStringSchema } from "../../protocol/ipc/validation.js";

/** room.create 携带的已授权设备凭据哈希上限(PROTOCOL.md §4.3.2)。 */
export const REMOTE_CONTROL_MAX_PERSISTED_DEVICES = 64;

const base64UrlSchema = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9_-]+$/, "must be base64url");

/** 客户端来源形态(契约 §12):区分 LLink 客户端、移动浏览器与桌面浏览器。 */
export const remoteControlClientKindSchema = z.enum([
  "llink",
  "mobile-browser",
  "desktop-browser",
  "unknown",
]);
export type RemoteControlClientKind = z.infer<typeof remoteControlClientKindSchema>;

/** 桌面实时投影的设备连接状态(契约 §12)。 */
export const remoteControlDeviceStatusSchema = z.enum(["online", "reconnecting", "offline"]);
export type RemoteControlDeviceStatus = z.infer<typeof remoteControlDeviceStatusSchema>;

/** 已授权设备列表条目(含实时在线投影;凭据本身不落桌面,只有哈希与元数据,§4.3/§12)。 */
export const remoteControlDeviceSchema = z
  .object({
    deviceId: nonEmptyStringSchema,
    deviceName: z.string(),
    clientKind: remoteControlClientKindSchema.optional(),
    grantedAt: z.number().int().positive(),
    lastSeenAt: z.number().int().positive(),
    status: remoteControlDeviceStatusSchema.optional(),
    connectedAt: z.number().int().positive().nullable().optional(),
  })
  .strict();
export type RemoteControlDevice = z.infer<typeof remoteControlDeviceSchema>;

/** 跨房间免二次确认重连所需的持久化形态(含 credHash;§4.3.2)。 */
export const remoteControlPersistedDeviceSchema = z
  .object({
    deviceId: nonEmptyStringSchema,
    deviceName: z.string(),
    clientKind: remoteControlClientKindSchema.optional(),
    grantedAt: z.number().int().positive(),
    lastSeenAt: z.number().int().positive(),
    credHash: base64UrlSchema,
  })
  .strict();
export type RemoteControlPersistedDevice = z.infer<typeof remoteControlPersistedDeviceSchema>;

export const remoteDevicesRefreshResultSchema = z
  .object({ devices: z.array(remoteControlDeviceSchema).max(REMOTE_CONTROL_MAX_PERSISTED_DEVICES) })
  .strict();
export type RemoteDevicesRefreshResult = z.infer<typeof remoteDevicesRefreshResultSchema>;

export const remoteDeviceRevokeRequestSchema = z
  .object({ deviceId: nonEmptyStringSchema })
  .strict();
export type RemoteDeviceRevokeRequest = z.infer<typeof remoteDeviceRevokeRequestSchema>;

export const remoteDeviceRenameRequestSchema = z
  .object({
    deviceId: nonEmptyStringSchema,
    deviceName: remoteControlDisplayNameSchema,
  })
  .strict();
export type RemoteDeviceRenameRequest = z.infer<typeof remoteDeviceRenameRequestSchema>;

export const remoteDeviceRenameResultSchema = z
  .object({
    success: z.boolean(),
    error: z.string().optional(),
    deviceName: z.string().optional(),
  })
  .strict();
export type RemoteDeviceRenameResult = z.infer<typeof remoteDeviceRenameResultSchema>;

export const remoteDeviceDisconnectRequestSchema = z
  .object({ deviceId: nonEmptyStringSchema })
  .strict();
export type RemoteDeviceDisconnectRequest = z.infer<typeof remoteDeviceDisconnectRequestSchema>;

/** 远程控制配置;Main 是 owner,Renderer 只经 IPC 读写。接入 Key 只回 hasAccessKey。 */
export const remoteControlConfigSchema = z
  .object({
    enabled: z.boolean(),
    workerBaseUrl: z.string(),
    hasAccessKey: z.boolean(),
    pairingTtlMs: z.number().int().positive(),
    allowNewDevices: z.boolean(),
    /** 空闲自动断开(桌面本地策略,§3.4);0 = 关闭。 */
    idleDisconnectMs: z.number().int().nonnegative(),
    /** 可选自定义本机显示名称(§12);空串表示回落宿主机 hostname。 */
    desktopName: z.string().max(REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH).optional(),
  })
  .strict();
export type RemoteControlConfig = z.infer<typeof remoteControlConfigSchema>;

/** accessKey 为 write-only:写入凭据集中存储,不落明文配置、不进日志、不回读(§6.3)。 */
export const remoteControlConfigSetRequestSchema = z
  .object({
    enabled: z.boolean().optional(),
    workerBaseUrl: z.string().optional(),
    accessKey: z.string().min(32).max(256).optional(),
    pairingTtlMs: z.number().int().positive().optional(),
    allowNewDevices: z.boolean().optional(),
    idleDisconnectMs: z.number().int().nonnegative().optional(),
    desktopName: z.string().max(REMOTE_CONTROL_DEVICE_NAME_MAX_LENGTH).optional(),
  })
  .strict();
export type RemoteControlConfigSetRequest = z.infer<typeof remoteControlConfigSetRequestSchema>;

export const remoteControlConfigSetResultSchema = z
  .object({ success: z.boolean(), error: z.string().optional() })
  .strict();
export type RemoteControlConfigSetResult = z.infer<typeof remoteControlConfigSetResultSchema>;

export const remoteControlGatewayUpdateStateSchema = z.enum([
  "idle",
  "checking",
  "downloading",
  "applying",
  "pending_idle",
  "error",
]);
export type RemoteControlGatewayUpdateState = z.infer<typeof remoteControlGatewayUpdateStateSchema>;

export const remoteControlGatewayUpdateSnapshotSchema = z
  .object({
    supported: z.boolean(),
    autoUpdate: z.boolean(),
    feedOrigin: z.string(),
    state: remoteControlGatewayUpdateStateSchema,
    targetVersion: z.string().nullable(),
    pendingRestartVersion: z.string().nullable(),
    lastCheckedAt: z.number().int().nonnegative().nullable(),
    lastError: z.string().nullable(),
  })
  .strict();
export type RemoteControlGatewayUpdateSnapshot = z.infer<
  typeof remoteControlGatewayUpdateSnapshotSchema
>;

/** 测试连接结果:Main 持接入 Key 调 Worker `POST /api/health`(§1/§14)。 */
export const remoteControlTestResultSchema = z
  .object({
    success: z.boolean(),
    error: z.string().optional(),
    latencyMs: z.number().int().nonnegative().optional(),
    gatewayMode: z.enum(["official", "relay-only"]).optional(),
    selfHosted: z.boolean().optional(),
    serverVersion: z.string().optional(),
    webAssetsVersion: z.string().optional(),
    desktopVersion: z.string().optional(),
    outdated: z.boolean().optional(),
    proto: z.number().int().positive().optional(),
    activeBridges: z.number().int().nonnegative().optional(),
    update: remoteControlGatewayUpdateSnapshotSchema.optional(),
  })
  .strict();
export type RemoteControlTestResult = z.infer<typeof remoteControlTestResultSchema>;

export const remoteControlGatewayUpdateActionSchema = z.enum(["pull", "push", "restart"]);
export type RemoteControlGatewayUpdateAction = z.infer<
  typeof remoteControlGatewayUpdateActionSchema
>;

export const remoteControlGatewayUpdateRequestSchema = z
  .object({
    action: remoteControlGatewayUpdateActionSchema,
  })
  .strict();
export type RemoteControlGatewayUpdateRequest = z.infer<
  typeof remoteControlGatewayUpdateRequestSchema
>;

export const remoteControlGatewayUpdateResultSchema = z
  .object({
    success: z.boolean(),
    error: z.string().optional(),
    serverVersion: z.string().optional(),
    webAssetsVersion: z.string().optional(),
    desktopVersion: z.string().optional(),
    outdated: z.boolean().optional(),
    update: remoteControlGatewayUpdateSnapshotSchema.optional(),
  })
  .strict();
export type RemoteControlGatewayUpdateResult = z.infer<
  typeof remoteControlGatewayUpdateResultSchema
>;
