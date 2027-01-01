import { redactFeedbackText } from "@lcode/shared";
/* eslint-disable max-lines -- 反馈 HTTP 客户端集中维护新后端协议、鉴权头合并与响应归一化。 */
import { stat } from "node:fs/promises";
import { extname } from "node:path";

import type {
  ApiClient,
  ApiRequestInit,
  CreateFeedbackTicketInput,
  FeedbackAttachment,
  FeedbackAttachmentKind,
  FeedbackComment,
  FeedbackListQuery,
  FeedbackListResult,
  FeedbackTicketDetail,
  FeedbackTicketSummary,
} from "@lcode/shared";
import { createServiceLogger, type ServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { withRequestIdHeaderRecord } from "#src/domains/providers/builtin-providers/api/requestIdHeaders.js";
import {
  getNetworkErrorCodes,
  isRetryableConnectionEstablishmentError,
} from "#src/domains/providers/builtin-providers/api/networkErrorClassifier.js";
import { resolveClientConfigPlatform } from "#src/domains/runtime-environment/runtime-tools/clientPlatform.js";
import {
  FeedbackUploadCanceledError,
  uploadFeedbackAttachmentByCredential,
  type FeedbackUploadCredentialResponse,
  type FeedbackUploadProgressEvent,
} from "./feedbackAttachmentUploader.js";
import {
  mapCreatedTicket,
  mapMessageToComment,
  mapTicketDetail,
  mapTicketSummary,
  readString,
  toStableNumericId,
  type FeedbackMessageResponse,
  type FeedbackTicketDetailResponse,
  type FeedbackTicketSummaryResponse,
} from "./feedbackHttpMappers.js";

export { FeedbackUploadCanceledError };

interface FeedbackHttpClientOptions {
  baseUrl: string;
  apiClient: ApiClient;
  getAuthHeaders: () => Promise<Record<string, string>>;
  logger?: ServiceLogger;
}

interface FeedbackUploadFileOptions {
  messageId?: string;
  onUploadProgress?: (event: FeedbackUploadProgressEvent) => void;
  signal?: AbortSignal;
}

interface FeedbackCreateRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface FeedbackApiEnvelope<T> {
  code: number;
  msg?: string;
  data: T;
}

class FeedbackHttpStatusError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "FeedbackHttpStatusError";
  }
}

const defaultLogger = createServiceLogger("feedback-http");
const FEEDBACK_MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const FEEDBACK_MAX_LOG_ATTACHMENT_BYTES = 1024 * 1024 * 1024;
const FEEDBACK_CREATE_TIMEOUT_MS = 30_000;
const MAX_CACHED_UPLOAD_TOKENS = 64;

async function readResponseError(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const json = JSON.parse(text) as { msg?: unknown; detail?: unknown };
    if (typeof json.msg === "string" && json.msg.trim()) {
      return json.msg;
    }
    if (typeof json.detail === "string") {
      return json.detail;
    }
  } catch {
    // ignore
  }
  return text || `HTTP ${response.status}`;
}

function mergeFeedbackRequestHeaders(
  authHeaders: Record<string, string>,
  headers: RequestInit["headers"] | undefined,
): Record<string, string> {
  const next = { ...authHeaders };
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      next[key] = value;
    });
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      next[key] = value;
    }
  } else if (headers) {
    Object.entries(headers).forEach(([key, value]) => {
      next[key] = String(value);
    });
  }
  return withRequestIdHeaderRecord(next);
}

function getHeaderValue(headers: Record<string, string>, name: string): string | undefined {
  const expected = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === expected) {
      return value;
    }
  }
  return undefined;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getFeedbackMaxAttachmentBytes(kind: FeedbackAttachmentKind): number {
  return kind === "log" ? FEEDBACK_MAX_LOG_ATTACHMENT_BYTES : FEEDBACK_MAX_ATTACHMENT_BYTES;
}

function readEnvelopeCode(value: unknown): number | undefined {
  if (!isObjectRecord(value)) {
    return undefined;
  }
  const { code } = value;
  return typeof code === "number" ? code : undefined;
}

function summarizeStringField(value: unknown): { present: boolean; length?: number } {
  if (typeof value !== "string") {
    return { present: false };
  }
  return { present: true, length: value.length };
}

function summarizeFileNameField(value: unknown): {
  present: boolean;
  length?: number;
  extension?: string;
} {
  const summary = summarizeStringField(value);
  if (typeof value !== "string") {
    return summary;
  }
  const extension = extname(value);
  return extension ? { ...summary, extension } : summary;
}

function summarizeFeedbackCreateBody(body: Record<string, unknown>): Record<string, unknown> {
  const content = isObjectRecord(body.content) ? body.content : {};
  const environment = isObjectRecord(body.environment) ? body.environment : {};
  return {
    fields: Object.keys(body).sort(),
    title: summarizeStringField(body.title),
    hasDeviceMid: typeof body.device_mid === "string" && body.device_mid.length > 0,
    content: {
      fields: Object.keys(content).sort(),
      description: summarizeStringField(content.description),
      category: typeof content.category === "string" ? content.category : undefined,
      function: typeof content.function === "string" ? content.function : undefined,
      severity: typeof content.severity === "string" ? content.severity : undefined,
    },
    contact: summarizeStringField(body.contact),
    environment: {
      fields: Object.keys(environment).sort(),
      appVersion: environment.app_version,
      platform: environment.platform,
      releaseChannel: environment.release_channel,
      osCategory: environment.os_category,
      osVersion: environment.os_version,
      source: environment.source,
    },
  };
}

function summarizeUploadCredentialBody(body: Record<string, unknown>): Record<string, unknown> {
  return {
    fields: Object.keys(body).sort(),
    hasTicketId: typeof body.ticket_id === "string" && body.ticket_id.length > 0,
    hasMessageId: typeof body.message_id === "string" && body.message_id.length > 0,
    fileName: summarizeFileNameField(body.file_name),
    size: typeof body.size === "number" ? body.size : undefined,
  };
}

function summarizeRequestBody(
  path: string,
  method: string,
  body: RequestInit["body"] | null | undefined,
): Record<string, unknown> | undefined {
  if (typeof body !== "string") {
    return undefined;
  }
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!isObjectRecord(parsed)) {
      return { jsonType: typeof parsed };
    }
    // 反馈创建失败时 RPC 日志只记录了 database error，缺少 HTTP 边界证据。
    // 这里仅记录字段和值摘要，避免把用户反馈正文、联系方式、token 或完整设备 ID 写入日志。
    if (method.toUpperCase() === "POST" && path === "/feedback/ticket") {
      return summarizeFeedbackCreateBody(parsed);
    }
    // 日志包超出反馈后端单附件限制时只返回 parameter error；
    // 上传凭证日志需要记录脱敏后的 file_name/size，才能从客户端侧定位是哪个附件被拒绝。
    if (method.toUpperCase() === "POST" && path === "/feedback/attachment/upload-credential") {
      return summarizeUploadCredentialBody(parsed);
    }
    return { fields: Object.keys(parsed).sort() };
  } catch {
    return { unparsable: true, length: body.length };
  }
}

function sanitizeFeedbackLogUrl(url: string): string {
  try {
    const parsed = new URL(url);
    // 工单详情和消息路径包含 ticket id，完整 URL 落盘会泄露用户工单标识。
    // 日志只保留目标 origin 和路由模板，并移除查询参数，实际请求仍使用原始 URL。
    const pathname = parsed.pathname.replace(/(\/feedback\/ticket\/)[^/]+(?=\/|$)/, "$1:ticketId");
    return `${parsed.origin}${pathname}`;
  } catch {
    return "<invalid-feedback-url>";
  }
}

export class FeedbackHttpClient {
  private readonly ticketUploadTokens = new Map<string, string>();

  constructor(private readonly options: FeedbackHttpClientOptions) {}

  private rememberUploadToken(ticketId: string, uploadToken: string | undefined): void {
    if (!uploadToken) return;
    if (this.ticketUploadTokens.size >= MAX_CACHED_UPLOAD_TOKENS) {
      const oldestKey = this.ticketUploadTokens.keys().next().value;
      if (oldestKey !== undefined) {
        this.ticketUploadTokens.delete(oldestKey);
      }
    }
    this.ticketUploadTokens.set(ticketId, uploadToken);
  }

  private get apiBaseUrl(): string {
    return this.options.baseUrl.replace(/\/+$/, "");
  }

  private get logger(): ServiceLogger {
    return this.options.logger ?? defaultLogger;
  }

  private async request<T>(
    path: string,
    init?: ApiRequestInit,
    authHeaders?: Record<string, string>,
  ): Promise<T> {
    const headers = mergeFeedbackRequestHeaders(
      authHeaders ?? (await this.options.getAuthHeaders()),
      init?.headers,
    );
    const url = `${this.apiBaseUrl}${path}`;
    const method = init?.method ?? "GET";
    const requestId = getHeaderValue(headers, "x-request-id");
    const logContext = {
      method,
      url: sanitizeFeedbackLogUrl(url),
      requestId,
      hasAuthorization: Boolean(getHeaderValue(headers, "Authorization")),
      hasDeviceMid: Boolean(getHeaderValue(headers, "X-Device-Mid")),
      acceptLanguage: getHeaderValue(headers, "Accept-Language"),
      body: summarizeRequestBody(path, method, init?.body),
    };
    const startedAt = Date.now();
    let requestAttemptCount = 1;
    this.logger.info(undefined, "反馈 HTTP 请求开始", logContext);
    let response: Response;
    try {
      response = await requestWithHandshakeRetry(
        () =>
          this.options.apiClient.request(url, {
            ...init,
            headers,
          }),
        ({ attempt, error, nextAttempt }) => {
          requestAttemptCount = nextAttempt;
          this.logger.warn(undefined, "反馈 HTTP 建连失败，准备重试", {
            ...logContext,
            attempt,
            nextAttempt,
            maxAttempts: 3,
            error: getErrorMessage(error),
            errorCodes: getNetworkErrorCodes(error),
          });
        },
      );
    } catch (error) {
      this.logger.warn(undefined, "反馈 HTTP 请求网络失败", {
        ...logContext,
        durationMs: Date.now() - startedAt,
        attemptCount: requestAttemptCount,
        error: getErrorMessage(error),
        errorCodes: getNetworkErrorCodes(error),
      });
      throw error;
    }
    const durationMs = Date.now() - startedAt;
    if (!response.ok) {
      const message = await readResponseError(response);
      this.logger.warn(undefined, "反馈 HTTP 请求失败", {
        ...logContext,
        durationMs,
        status: response.status,
        statusText: response.statusText,
        msg: message,
      });
      throw new FeedbackHttpStatusError(message, response.status);
    }
    if (response.status === 204) {
      this.logger.info(undefined, "反馈 HTTP 请求成功", {
        ...logContext,
        durationMs,
        status: response.status,
      });
      return undefined as T;
    }
    let responseJson: unknown;
    try {
      responseJson = await response.json();
    } catch (error) {
      this.logger.warn(undefined, "反馈 HTTP 响应解析失败", {
        ...logContext,
        durationMs,
        status: response.status,
        error: getErrorMessage(error),
      });
      throw error;
    }
    try {
      const result = unwrapFeedbackResponse<T>(responseJson);
      this.logger.info(undefined, "反馈 HTTP 请求成功", {
        ...logContext,
        durationMs,
        status: response.status,
        code: readEnvelopeCode(responseJson),
      });
      return result;
    } catch (error) {
      this.logger.warn(undefined, "反馈 HTTP 请求业务失败", {
        ...logContext,
        durationMs,
        status: response.status,
        code: readEnvelopeCode(responseJson),
        msg: getErrorMessage(error),
      });
      throw error;
    }
  }

  async create(
    input: CreateFeedbackTicketInput,
    options: FeedbackCreateRequestOptions = {},
  ): Promise<FeedbackTicketDetail> {
    const authHeaders = await this.options.getAuthHeaders();
    const deviceMid = getHeaderValue(authHeaders, "X-Device-Mid");
    if (!deviceMid) {
      throw new Error("Missing feedback device_mid");
    }
    const { locale } = input;
    const ticket = await this.request<FeedbackTicketSummaryResponse>(
      "/feedback/ticket",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(locale ? { "Accept-Language": locale } : {}),
        },
        // 创建工单是用户可见的第一阶段，不能无限等待网络或后端悬挂。
        // 超时和取消都收敛到统一 ApiClient，避免 UI 停在“正在连接反馈服务”。
        timeoutMs: options.timeoutMs ?? FEEDBACK_CREATE_TIMEOUT_MS,
        signal: options.signal,
        body: JSON.stringify({
          title: redactFeedbackText(input.title),
          device_mid: deviceMid,
          content: {
            description: redactFeedbackText(input.description),
            category: input.type,
            function: input.module,
            severity: input.severity,
          },
          contact: input.contact,
          environment: toFeedbackEnvironment(input),
        }),
      },
      authHeaders,
    );
    this.rememberUploadToken(ticket.ticket_id, readString(ticket.upload_token));
    return mapCreatedTicket(ticket, input);
  }

  async list(query: FeedbackListQuery = {}): Promise<FeedbackListResult> {
    const result = await this.request<{ items?: FeedbackTicketSummaryResponse[] }>(
      buildFeedbackListPath(query),
    );
    const mapped = (result.items ?? []).map((item) => mapTicketSummary(item));
    const filtered = mapped.filter((item) => {
      if (query.status && item.status !== query.status) return false;
      if (query.type && item.type !== query.type) return false;
      return true;
    });
    return {
      items: filtered,
      total: filtered.length,
    };
  }

  async get(id: string): Promise<FeedbackTicketDetail> {
    const ticket = await this.request<FeedbackTicketDetailResponse>(
      `/feedback/ticket/${encodeURIComponent(id)}`,
    );
    return mapTicketDetail(ticket);
  }

  /**
   * 批量拉取工单最新状态与回复摘要（走 cfworker-remote 边缘节点，国内用户稳定可达）。
   * 若线上网关尚未升级该路由（返回 404/405），自动降级为逐条 GET /feedback/ticket/:id。
   */
  async syncTickets(ticketIds: readonly string[]): Promise<FeedbackTicketSummary[]> {
    const uniqueIds = Array.from(new Set(ticketIds.map((id) => id.trim()).filter(Boolean))).slice(
      0,
      20,
    );
    if (uniqueIds.length === 0) {
      return [];
    }
    try {
      const result = await this.request<{ items?: FeedbackTicketSummaryResponse[] }>(
        "/feedback/tickets/sync",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          timeoutMs: 15_000,
          body: JSON.stringify({ ticket_ids: uniqueIds }),
        },
      );
      return (result.items ?? []).map((item) => mapTicketSummary(item));
    } catch (error) {
      if (
        error instanceof FeedbackHttpStatusError &&
        (error.status === 404 || error.status === 405)
      ) {
        const settled = await Promise.all(
          uniqueIds.slice(0, 10).map(async (id) => {
            try {
              return await this.get(id);
            } catch {
              return null;
            }
          }),
        );
        return settled.filter((item): item is FeedbackTicketDetail => item !== null);
      }
      throw error;
    }
  }

  async comment(id: string, body: string): Promise<FeedbackComment> {
    const uploadToken = this.ticketUploadTokens.get(id);
    const message = await this.request<FeedbackMessageResponse>(
      `/feedback/ticket/${encodeURIComponent(id)}/message`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(uploadToken ? { "X-Feedback-Upload-Token": uploadToken } : {}),
        },
        body: JSON.stringify({ content: { text: redactFeedbackText(body) } }),
      },
    );
    return mapMessageToComment(message, 1);
  }

  async uploadFile(
    ticketId: string,
    kind: FeedbackAttachmentKind,
    filePath: string,
    filename: string,
    contentType: string,
    options?: FeedbackUploadFileOptions,
  ): Promise<FeedbackAttachment> {
    if (options?.signal?.aborted) {
      throw new FeedbackUploadCanceledError();
    }
    const fileStats = await stat(filePath);
    const maxAttachmentBytes = getFeedbackMaxAttachmentBytes(kind);
    if (fileStats.size > maxAttachmentBytes) {
      // 日志附件允许上传到 1GB；普通反馈附件仍保持较小上限。
      // 客户端先校验可以避免无意义请求，并给 UI 返回稳定错误。
      throw new Error(`Feedback attachment exceeds max size ${maxAttachmentBytes}`);
    }
    const uploadToken = this.ticketUploadTokens.get(ticketId);
    const credential = await this.request<FeedbackUploadCredentialResponse>(
      "/feedback/attachment/upload-credential",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(uploadToken ? { "X-Feedback-Upload-Token": uploadToken } : {}),
        },
        body: JSON.stringify({
          ticket_id: ticketId,
          ...(options?.messageId ? { message_id: options.messageId } : {}),
          ...(uploadToken ? { upload_token: uploadToken } : {}),
          file_name: filename,
          content_type: contentType,
          size: fileStats.size,
        }),
      },
    );
    if (fileStats.size > credential.max_size) {
      throw new Error(`Feedback attachment exceeds max size ${credential.max_size}`);
    }
    await uploadFeedbackAttachmentByCredential({
      apiClient: this.options.apiClient,
      credential,
      filePath,
      filename,
      contentType,
      size: fileStats.size,
      onUploadProgress: options?.onUploadProgress,
      signal: options?.signal,
    });
    return {
      id: toStableNumericId(credential.attachment_id, 1),
      kind,
      filename,
      size: fileStats.size,
      redacted: false,
      content_type: contentType,
      download_url: null,
      preview_url: null,
      created_at: new Date().toISOString(),
    };
  }
}

function buildFeedbackListPath(query: FeedbackListQuery): string {
  const params = new URLSearchParams();
  // 新反馈列表接口支持服务端 limit/offset；只在客户端 slice 会导致刷新列表总是拉全量。
  if (query.limit !== undefined && query.limit >= 0) {
    params.set("limit", String(query.limit));
  }
  if (query.offset !== undefined && query.offset >= 0) {
    params.set("offset", String(query.offset));
  }
  const suffix = params.toString();
  return suffix ? `/feedback/ticket?${suffix}` : "/feedback/ticket";
}

function unwrapFeedbackResponse<T>(value: unknown): T {
  if (!isObjectRecord(value) || !("code" in value)) {
    return value as T;
  }
  const envelope = value as unknown as FeedbackApiEnvelope<T>;
  if (envelope.code !== 0) {
    throw new Error(envelope.msg?.trim() || `Feedback API error ${envelope.code}`);
  }
  return envelope.data;
}

function toFeedbackEnvironment(input: CreateFeedbackTicketInput): Record<string, unknown> {
  const device = input.device ?? {};
  const environment: Record<string, unknown> = {};
  assignDefined(environment, "app_version", device.appVersion);
  // 反馈后端与 client/configs 使用同一套平台键；传 desktop 会让反馈无法按真实系统架构归类。
  assignDefined(
    environment,
    "platform",
    resolveClientConfigPlatform(device.osPlatform, device.osArch),
  );
  assignDefined(environment, "release_channel", process.env.LCODE_ENV?.trim() || "stable");
  assignDefined(environment, "os_category", device.osPlatform ?? process.platform);
  assignDefined(environment, "os_version", device.osVersion ?? device.osRelease ?? process.version);
  assignDefined(environment, "build_commit_id", device.buildCommitId);
  assignDefined(environment, "build_time", device.buildTime);
  assignDefined(environment, "electron_version", device.electronVersion);
  assignDefined(environment, "node_version", device.nodeVersion);
  assignDefined(environment, "os_type", device.osType);
  assignDefined(environment, "os_platform", device.osPlatform);
  assignDefined(environment, "os_release", device.osRelease);
  assignDefined(environment, "os_arch", device.osArch);
  assignDefined(environment, "agent_provider", device.agentProvider);
  assignDefined(environment, "agent_framework", device.agentFramework ?? input.framework);
  assignDefined(environment, "agent_model", device.agentModel);
  assignDefined(environment, "agent_model_display", device.agentModelDisplay);
  assignDefined(environment, "source", input.source);
  return environment;
}

function assignDefined(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined || value === null || value === "") {
    return;
  }
  target[key] = typeof value === "string" ? redactFeedbackText(value) : value;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function requestWithHandshakeRetry(
  request: () => Promise<Response>,
  onRetry?: (event: { attempt: number; nextAttempt: number; error: unknown }) => void,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await request();
    } catch (error) {
      lastError = error;
      // Cloudflare/本机代理链路偶发 TLS 握手或 Undici 建连阶段失败。
      // 请求还没稳定到达后端时允许多次短重试；即使请求已收口到 ApiClient，
      // 这里仍保留反馈接口自己的轻量重试，避免“我的反馈”等轻量请求直接显示 fetch failed。
      if (attempt >= 3 || !isRetryableConnectionEstablishmentError(error)) {
        break;
      }
      onRetry?.({ attempt, nextAttempt: attempt + 1, error });
      await delay(300 * attempt);
    }
  }
  throw lastError;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
