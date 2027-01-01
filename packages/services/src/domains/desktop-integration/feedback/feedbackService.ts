import { basename, join } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";

import type {
  ApiClient,
  FeedbackDeviceInfo,
  FeedbackLogArchive,
  FeedbackUnreadSummary,
} from "@lcode/shared";
import {
  LCODE_BUILD_TIME,
  LCODE_COMMIT,
  LCODE_UPDATE_SERVICE_ORIGIN,
  LCODE_VERSION,
} from "@lcode/shared";
import { Emitter } from "@lcode/rpc";
import { arch, platform, release, type as osType } from "node:os";

import type { ICredentialService } from "#src/domains/providers/credential/credential.js";
import type { IOAuthService } from "#src/domains/providers/oauth/oauth.js";
import type { FeedbackUploadProgress, IFeedbackService } from "./feedback.js";
import { FeedbackHttpClient, FeedbackUploadCanceledError } from "./feedbackHttpClient.js";
import { cleanupLogArchive, prepareCompactLogArchive } from "./compactLogArchive.js";
import { getFeedbackAttachmentDir } from "#src/foundation/paths.js";
import { FeedbackLocalTicketStore } from "./feedbackLocalTicketStore.js";

const LCODE_JWT_TOKEN_KEY = "lcodejwttoken";
const DEFAULT_SYNC_COOLDOWN_MS = 25_000;
const MAX_SYNC_CANDIDATES = 20;
const GITHUB_ISSUE_ID_PATTERN = /^(?:#|GH-)?\d+$/iu;

export interface CreateFeedbackServiceOptions {
  credentialService: ICredentialService;
  oauthService: IOAuthService;
  apiClient: ApiClient;
  getDeviceMid?: () => string | undefined;
  apiBaseUrl?: string;
  /** 后台自动同步最小冷却时间（毫秒），默认 25 秒，可在测试中覆盖。 */
  syncCooldownMs?: number;
  createFullLogArchive?: (
    sourceDir: string,
    options?: {
      onProgress?: (event: { processedBytes: number; totalBytes: number }) => void;
    },
  ) => Promise<FeedbackLogArchive>;
  revealPath?: (path: string) => Promise<void>;
  localStoreDir?: string;
}

function resolveApiBaseUrl(explicit?: string): string {
  return (
    explicit?.trim() ||
    process.env.LCODE_FEEDBACK_API_BASE?.trim() ||
    `${LCODE_UPDATE_SERVICE_ORIGIN}/api/v1`
  );
}

function buildDeviceSnapshot(): FeedbackDeviceInfo {
  return {
    appVersion: LCODE_VERSION,
    buildCommitId: LCODE_COMMIT,
    buildTime: LCODE_BUILD_TIME,
    nodeVersion: process.version,
    osType: osType(),
    osPlatform: platform(),
    osRelease: release(),
    // node:os.version() 在 macOS 上是完整 Darwin kernel 字符串，超过后端 os_version VARCHAR(64) 会写库失败。
    osVersion: release(),
    osArch: arch(),
  };
}

export function createFeedbackService(options: CreateFeedbackServiceOptions): IFeedbackService {
  const apiBaseUrl = resolveApiBaseUrl(options.apiBaseUrl);
  function getHostDeviceMid(): string | undefined {
    return options.getDeviceMid?.()?.trim() || undefined;
  }

  function requireHostDeviceMid(): string {
    const deviceMid = getHostDeviceMid();
    if (!deviceMid) {
      throw new Error("Missing feedback device_mid");
    }
    return deviceMid;
  }

  async function getLcodeJwtToken(): Promise<string | undefined> {
    return (await options.credentialService.load(LCODE_JWT_TOKEN_KEY))?.trim() || undefined;
  }

  const httpClient = new FeedbackHttpClient({
    baseUrl: apiBaseUrl,
    apiClient: options.apiClient,
    getAuthHeaders: async () => {
      const headers: Record<string, string> = {};
      const deviceMid = getHostDeviceMid();
      // feedback 的 device_mid 必须复用宿主 deviceMid（与 provider 请求头、远控同一身份）；
      // 不单独生成 fb_ 身份，否则同一台机器在不同系统里会被拆成两个设备。
      if (deviceMid) {
        headers["X-Device-Mid"] = deviceMid;
      }
      const jwtToken = await getLcodeJwtToken();
      if (jwtToken) {
        headers.Authorization = `Bearer ${jwtToken}`;
      }
      return headers;
    },
  });
  const localTicketStore = new FeedbackLocalTicketStore(options.localStoreDir);
  const uploadProgressEmitters = new Map<string, Emitter<FeedbackUploadProgress>>();
  const activeUploadControllers = new Map<string, AbortController>();
  const activeCreateControllers = new Map<string, AbortController>();
  const unreadEmitter = new Emitter<FeedbackUnreadSummary>();
  const lastSyncAtByDevice = new Map<string, number>();
  const inFlightSyncByDevice = new Map<string, Promise<FeedbackUnreadSummary>>();
  const syncCooldownMs = Math.max(0, options.syncCooldownMs ?? DEFAULT_SYNC_COOLDOWN_MS);
  let lastEmittedUnreadKey: string | null = null;

  function serializeUnreadSummary(summary: FeedbackUnreadSummary): string {
    return `${summary.unreadCount}|${summary.unreadTicketIds.join(",")}|${summary.latestTicketId ?? ""}|${summary.latestUnreadReason ?? ""}`;
  }

  function emitUnreadIfChanged(summary: FeedbackUnreadSummary): void {
    const key = serializeUnreadSummary(summary);
    if (key === lastEmittedUnreadKey) return;
    lastEmittedUnreadKey = key;
    unreadEmitter.fire(summary);
  }

  async function syncDeviceUpdates(
    deviceMid: string,
    force = false,
  ): Promise<FeedbackUnreadSummary> {
    const existingInFlight = inFlightSyncByDevice.get(deviceMid);
    if (existingInFlight) {
      return existingInFlight;
    }

    const run = (async (): Promise<FeedbackUnreadSummary> => {
      const localItems = await localTicketStore.list(deviceMid, { limit: MAX_SYNC_CANDIDATES });
      const candidates = localItems.filter((item) => GITHUB_ISSUE_ID_PATTERN.test(item.id));
      if (candidates.length === 0) {
        const summary = await localTicketStore.getUnreadSummary(deviceMid);
        emitUnreadIfChanged(summary);
        return summary;
      }

      const now = Date.now();
      const lastSyncAt = lastSyncAtByDevice.get(deviceMid) ?? 0;
      if (!force && syncCooldownMs > 0 && now - lastSyncAt < syncCooldownMs) {
        const summary = await localTicketStore.getUnreadSummary(deviceMid);
        emitUnreadIfChanged(summary);
        return summary;
      }

      lastSyncAtByDevice.set(deviceMid, now);
      try {
        const remoteItems = await httpClient.syncTickets(candidates.map((item) => item.id));
        const { unreadSummary } = await localTicketStore.applyRemoteUpdates(deviceMid, remoteItems);
        emitUnreadIfChanged(unreadSummary);
        return unreadSummary;
      } catch (_err) {
        // 远端同步失败时保留本机已有记录与未读状态，不阻断页面交互。
        void _err;
        return localTicketStore.getUnreadSummary(deviceMid);
      }
    })();

    inFlightSyncByDevice.set(deviceMid, run);
    try {
      return await run;
    } finally {
      if (inFlightSyncByDevice.get(deviceMid) === run) {
        inFlightSyncByDevice.delete(deviceMid);
      }
    }
  }

  function getUploadProgressEmitter(id: string): Emitter<FeedbackUploadProgress> {
    const current = uploadProgressEmitters.get(id);
    if (current) return current;
    const emitter = new Emitter<FeedbackUploadProgress>({
      onDidRemoveLastListener: () => {
        uploadProgressEmitters.delete(id);
        emitter.dispose();
      },
    });
    uploadProgressEmitters.set(id, emitter);
    return emitter;
  }

  return {
    create: async (input, createOptions) => {
      const device = input.device ?? buildDeviceSnapshot();
      const operationId = createOptions?.operationId?.trim();
      const controller = new AbortController();
      if (operationId) {
        // UI 取消创建工单时不能只关闭弹窗；host 需要能按 operationId
        // 找到当前 HTTP 请求并 abort，避免“正在连接反馈服务”永久悬挂。
        activeCreateControllers.get(operationId)?.abort();
        activeCreateControllers.set(operationId, controller);
      }
      try {
        const ticket = await httpClient.create(
          {
            ...input,
            device,
          },
          {
            signal: controller.signal,
          },
        );
        // 无论是否持有历史账号令牌，本机提交的反馈均写入本地 tickets.json，
        // 供「我的反馈」离线查看、一键跳转 GitHub Issue 以及仅本地删除。
        const deviceMid = requireHostDeviceMid();
        await localTicketStore.upsert(deviceMid, ticket);
        emitUnreadIfChanged(await localTicketStore.getUnreadSummary(deviceMid));
        return ticket;
      } finally {
        if (operationId && activeCreateControllers.get(operationId) === controller) {
          activeCreateControllers.delete(operationId);
        }
      }
    },
    cancelCreate: async (operationId) => {
      const key = operationId.trim();
      if (!key) return;
      activeCreateControllers.get(key)?.abort();
    },
    list: async (query) => {
      const deviceMid = requireHostDeviceMid();
      if (query?.refreshStatuses) {
        await syncDeviceUpdates(deviceMid, true);
      }
      const items = await localTicketStore.list(deviceMid, query);
      return { items, total: items.length };
    },
    getUnreadSummary: async () => {
      const deviceMid = getHostDeviceMid();
      if (!deviceMid) {
        return {
          unreadCount: 0,
          unreadTicketIds: [],
          latestTicketId: null,
          latestUnreadReason: null,
        };
      }
      const summary = await localTicketStore.getUnreadSummary(deviceMid);
      emitUnreadIfChanged(summary);
      return summary;
    },
    syncUpdates: async (syncOptions) => {
      const deviceMid = getHostDeviceMid();
      if (!deviceMid) {
        return {
          unreadCount: 0,
          unreadTicketIds: [],
          latestTicketId: null,
          latestUnreadReason: null,
        };
      }
      return syncDeviceUpdates(deviceMid, Boolean(syncOptions?.force));
    },
    markRead: async (ticketIds) => {
      const deviceMid = getHostDeviceMid();
      if (!deviceMid) {
        return {
          unreadCount: 0,
          unreadTicketIds: [],
          latestTicketId: null,
          latestUnreadReason: null,
        };
      }
      const { unreadSummary } = await localTicketStore.markRead(deviceMid, ticketIds);
      emitUnreadIfChanged(unreadSummary);
      return unreadSummary;
    },
    onDidChangeUnread: unreadEmitter.event,
    deleteLocal: async (id) => {
      const deviceMid = requireHostDeviceMid();
      await localTicketStore.delete(deviceMid, id);
      emitUnreadIfChanged(await localTicketStore.getUnreadSummary(deviceMid));
    },
    get: (id) => httpClient.get(id),
    comment: (id, body) => httpClient.comment(id, body),
    uploadAttachmentWithProgress: async (id, kind, file, progressId) => {
      const filename = file.filename ?? basename(file.path);
      const contentType = file.contentType ?? (kind === "image" ? "image/png" : "application/zip");
      const emitter = getUploadProgressEmitter(progressId);
      emitter.fire({
        id: progressId,
        phase: "preparing",
        uploadedBytes: 0,
        totalBytes: 0,
      });
      const controller = new AbortController();
      activeUploadControllers.set(progressId, controller);
      return httpClient
        .uploadFile(id, kind, file.path, filename, contentType, {
          messageId: file.messageId,
          signal: controller.signal,
          onUploadProgress: (event) => {
            emitter.fire({
              id: progressId,
              phase: event.uploadedBytes >= event.totalBytes ? "complete" : "uploading",
              uploadedBytes: event.uploadedBytes,
              totalBytes: event.totalBytes,
            });
          },
        })
        .catch((error) => {
          if (error instanceof FeedbackUploadCanceledError) {
            emitter.fire({
              id: progressId,
              phase: "canceled",
              uploadedBytes: 0,
              totalBytes: 0,
            });
          }
          throw error;
        })
        .finally(() => {
          activeUploadControllers.delete(progressId);
        });
    },
    cancelUpload: async (progressId) => {
      activeUploadControllers.get(progressId)?.abort();
    },
    onDynamicUploadProgress: (id) => getUploadProgressEmitter(id).event,
    uploadAttachmentData: async (id, kind, file) => {
      const attachmentRootDir = getFeedbackAttachmentDir();
      await mkdir(attachmentRootDir, { recursive: true });
      const tempDir = await mkdtemp(join(attachmentRootDir, "attachment-"));
      // 附件名来自 renderer，不能作为本地相对路径使用。
      const filename = basename(file.filename.replaceAll("\\", "/")) || "attachment";
      const tempPath = join(tempDir, "content");
      try {
        await writeFile(tempPath, Buffer.from(file.dataBase64, "base64"));
        return await httpClient.uploadFile(id, kind, tempPath, filename, file.contentType, {
          messageId: file.messageId,
        });
      } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    },
    getDeviceSnapshot: async () => buildDeviceSnapshot(),
    prepareCompactLogArchive: async (archiveOptions) => {
      const progressId = archiveOptions?.progressId;
      const progressEmitter = progressId ? getUploadProgressEmitter(progressId) : null;
      return prepareCompactLogArchive({
        full: archiveOptions?.full,
        createFullArchive: options.createFullLogArchive,
        onProgress: progressEmitter
          ? (event) => {
              progressEmitter.fire({
                id: progressId!,
                phase: "preparing",
                uploadedBytes: event.processedBytes,
                totalBytes: event.totalBytes,
              });
            }
          : undefined,
      });
    },
    cleanupPreparedLogArchive: (path) => cleanupLogArchive(path),
  };
}
