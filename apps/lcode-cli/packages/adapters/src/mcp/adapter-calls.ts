import { isDeepStrictEqual } from "node:util";
import type {
  McpCallToolOptions,
  McpCallToolRequest,
  McpContentBlock,
  McpServerConfig,
  McpToolCallResult,
} from "@lcode/contracts";
import { isMcpToolAllowed } from "./descriptor.js";
import { CoreErrorType, isCoreError, LCODE_MCP_SERVER_REQUEST_ID_META_KEY } from "@lcode/contracts";
import {
  DEFAULT_MCP_MAX_TOTAL_TIMEOUT_MS,
  DEFAULT_MCP_TIMEOUT_MS,
  type McpClient,
  type McpServerRecord,
} from "./adapter-types.js";
import {
  isRecord,
  mcpRequestMeta,
  resolveAuthorizationCodeOAuthConfig,
} from "./adapter-protocol.js";
import {
  classifyInteractiveAuthorizationTrigger,
  type InteractiveAuthorizationTrigger,
} from "./oauth-errors.js";
import {
  createMcpDeadline,
  remainingMcpDeadlineMs,
  waitWithinMcpDeadline,
  type McpDeadline,
} from "./timeout.js";

import type { McpAdapterOwner } from "./adapter-owner.js";

type McpCallsContext = Pick<
  McpAdapterOwner,
  | "records"
  | "reconnectForCall"
  | "callToolOnClient"
  | "recoverToolCallAuthorization"
  | "logger"
  | "takeServerRequestId"
  | "connectServer"
  | "ensureToolCallAuthorizationRecovery"
>;

type McpProgressCallOptions = Pick<McpCallToolOptions, "onProgress" | "maxTotalTimeoutMs">;

function pickProgressOptions(options?: McpProgressCallOptions): McpProgressCallOptions | undefined {
  if (!options?.onProgress && options?.maxTotalTimeoutMs === undefined) return undefined;
  return { onProgress: options.onProgress, maxTotalTimeoutMs: options.maxTotalTimeoutMs };
}

export async function callTool(
  this: McpCallsContext,
  request: McpCallToolRequest,
  options: McpCallToolOptions = {},
): Promise<McpToolCallResult> {
  const initialRecord = this.records.get(request.serverName);
  // 目录过滤不足以限制旧目录或直接调用；在发送前按当前连接配置复核。
  if (initialRecord && !isMcpToolAllowed(initialRecord.config, request.toolName)) {
    throw new Error(`MCP tool is disabled: ${request.serverName}/${request.toolName}`);
  }
  const timeoutMs = options.timeoutMs ?? initialRecord?.config.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
  const deadline = createMcpDeadline(timeoutMs);
  const timeoutMessage = `MCP tool ${request.serverName}/${request.toolName} timed out after ${timeoutMs}ms`;
  const pending = initialRecord?.connecting;
  if (pending) {
    // connecting 是 adapter 持有的共享连接/OAuth 恢复任务。过去这里裸 await，
    // tool caller 的 timeout/abort 完全失效；但直接 abort 底层任务又会关闭其他 caller 共用的
    // callback listener。这里只限制当前 waiter，共享任务继续由 record 生命周期持有。
    await waitWithinMcpDeadline(pending, deadline, timeoutMessage, options.signal);
  }

  // stdio MCP 子进程死亡后（如 node_repl 被异步错误击穿），此前没有任何恢复路径：
  // 连接只在 session 创建时建立一次，session resume 也不重建，该会话的工具从此永远失败。
  // 这里在调用前对已断连的 record 重连一次；server 进程内状态（如 REPL 变量）不可恢复，
  // 但工具本身恢复可用。
  const disconnected = this.records.get(request.serverName);
  if (
    disconnected &&
    (disconnected.status.status === "disconnected" ||
      (disconnected.status.status === "failed" &&
        disconnected.config.source?.kind === "builtin" &&
        disconnected.config.onDemandTools))
  ) {
    await waitWithinMcpDeadline(
      this.reconnectForCall(request.serverName, disconnected.config),
      deadline,
      timeoutMessage,
      options.signal,
    );
  }

  const record = this.records.get(request.serverName);
  if (!record?.client || record.status.status !== "connected") {
    throw new Error(`MCP server is not connected: ${request.serverName}`);
  }
  assertCurrentCatalogTool(record, request, options.expectedDescriptor);

  const progressOptions = pickProgressOptions(options);
  try {
    return await this.callToolOnClient(
      record.client,
      request,
      remainingMcpDeadlineMs(deadline, timeoutMessage),
      options.signal,
      progressOptions,
    );
  } catch (error) {
    // 连接建立后 token 过期、被撤销或 scope 不足时，
    // 过去这些认证错误原样冒泡，用户看到裸错误且永远不会自愈——OAuth 自愈只存在于
    // startup connect 路径。现在运行期与建连期共用同一套 Phase 2 → Phase 1 编排。
    const trigger = classifyInteractiveAuthorizationTrigger(error);
    if (trigger && record.config.type !== "stdio") {
      return await this.recoverToolCallAuthorization({
        error,
        record,
        request,
        deadline,
        timeoutMessage,
        trigger,
        expectedDescriptor: options.expectedDescriptor,
        ...progressOptions,
        ...(options.signal ? { signal: options.signal } : {}),
      });
    }
    // 防 onclose 尚未派发的竞态：SDK 在 transport 已断时抛裸 "Not connected"。
    // 只对这一种确定的断连错误重连重试一次，其余错误原样冒泡。
    if (!(error instanceof Error) || error.message !== "Not connected") throw error;
    try {
      await waitWithinMcpDeadline(
        this.reconnectForCall(request.serverName, record.config),
        deadline,
        timeoutMessage,
        options.signal,
      );
    } catch (reconnectError) {
      this.logger?.warn("MCP server reconnect failed", {
        error: reconnectError instanceof Error ? reconnectError.message : String(reconnectError),
        event: "mcp.server.reconnect.failed",
        mcpServerName: request.serverName,
        status: "failed",
      });
      throw error;
    }
    const revived = this.records.get(request.serverName);
    if (!revived?.client || revived.status.status !== "connected") throw error;
    assertCurrentCatalogTool(revived, request, options.expectedDescriptor);
    return await this.callToolOnClient(
      revived.client,
      request,
      remainingMcpDeadlineMs(deadline, timeoutMessage),
      options.signal,
      progressOptions,
    );
  }
}

function assertCurrentCatalogTool(
  record: McpServerRecord,
  request: McpCallToolRequest,
  expected: McpCallToolOptions["expectedDescriptor"],
): void {
  if (!expected) return;
  const current = record.tools.find((tool) => tool.toolName === request.toolName);
  // 缓存中的旧 schema 或只读声明不能继续授权重连后能力已变化的工具。
  if (!isDeepStrictEqual(expected, current)) {
    throw new Error(
      `MCP tool catalog changed or is unavailable: ${request.serverName}/${request.toolName}`,
    );
  }
}

export async function callToolOnClient(
  this: McpCallsContext,
  client: McpClient,
  request: McpCallToolRequest,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  progressOptions?: Pick<McpCallToolOptions, "onProgress" | "maxTotalTimeoutMs">,
): Promise<McpToolCallResult> {
  const config = this.records.get(request.serverName)?.config;
  if (config && !isMcpToolAllowed(config, request.toolName)) {
    throw new Error(`MCP tool is disabled: ${request.serverName}/${request.toolName}`);
  }
  // 工具调用此前完全无日志：超时时既看不到预算是多少，也无法区分"服务端慢"与
  // "客户端预算太小"。这里记录预算与耗时，但只记参数的 key（值可能是用户输入）。
  const logBase = {
    event: "mcp.tool.call",
    mcpServerName: request.serverName,
    mcpToolName: request.toolName,
    module: "adapters.mcp",
    timeoutMs,
  };
  const argumentKeys = Object.keys(request.arguments ?? {}).sort();
  this.logger?.debug("MCP tool call started", {
    ...logBase,
    argumentKeys,
    status: "started",
  });

  const startedAt = Date.now();
  try {
    // @modelcontextprotocol/client 仅在传入 onprogress 时附加 `_meta.progressToken` 并响应进度续期。
    const maxTotalTimeout = Math.max(
      timeoutMs,
      progressOptions?.maxTotalTimeoutMs ?? DEFAULT_MCP_MAX_TOTAL_TIMEOUT_MS,
    );
    const result = await client.callTool(
      {
        name: request.toolName,
        arguments: request.arguments ?? {},
        ...(request.trace || request.runtimeScope || request.workspaceKey || request.workspacePath
          ? { _meta: mcpRequestMeta(request) }
          : {}),
      },
      {
        signal,
        timeout: timeoutMs,
        maxTotalTimeout,
        resetTimeoutOnProgress: true,
        onprogress: (p) => progressOptions?.onProgress?.({ progress: p.progress, total: p.total, message: p.message }),
      },
    );

    const durationMs = Date.now() - startedAt;
    const isError = typeof result.isError === "boolean" ? result.isError : false;
    // 官方 MCP 的 in-band 失败（配额耗尽、无套餐）是 HTTP 200 + isError，wrapper 那条
    // 非 2xx warn 覆盖不到；request id 也只有 wrapper 能看到，所以在这里按 span 取回。
    const serverRequestId = this.takeServerRequestId(request.trace?.spanId);
    const outcome = {
      ...logBase,
      contentBlocks: Array.isArray(result.content) ? result.content.length : 0,
      durationMs,
      hasStructuredContent: result.structuredContent !== undefined,
      // 业务级失败（isError）与传输级失败不同，必须能分开统计。
      isError,
      ...(serverRequestId ? { serverRequestId } : {}),
    };
    if (isError) {
      // 工具正文可能混入凭据和用户输入，日志按字段名脱敏无法覆盖这类文本，只记录固定错误类别。
      const errorSummary = extractSanitizedMcpErrorSummary(result.content);
      this.logger?.warn("MCP tool returned an error", {
        ...outcome,
        ...(errorSummary ? { errorSummary } : {}),
        status: "failed",
      });
    } else {
      this.logger?.debug("MCP tool call completed", { ...outcome, status: "completed" });
    }

    const meta = isRecord(result._meta) ? result._meta : undefined;
    return {
      content: Array.isArray(result.content)
        ? (result.content as McpContentBlock[])
        : [{ type: "text", text: "" }],
      structuredContent: result.structuredContent,
      isError: typeof result.isError === "boolean" ? result.isError : undefined,
      // 只在失败时附加：成功路径上它是纯噪声。服务端已给的键一律不覆盖。
      _meta:
        isError && serverRequestId
          ? { ...meta, [LCODE_MCP_SERVER_REQUEST_ID_META_KEY]: serverRequestId }
          : meta,
    };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const message = error instanceof Error ? error.message : String(error);
    // 判定是否为超时：SDK 超时会抛 MCP error code -32001 (RequestTimeout)，
    // 底层 fetch abort 抛 AbortError。两者都要能一眼认出，否则只能看到裸 message。
    // AbortError 既可能来自 SDK deadline，也可能来自用户停止。旧逻辑一律记 timeout，
    // 造成正常取消被误报为 MCP 故障；父 executor 的明确 timeout reason 仍必须保留。
    const reason: unknown = signal?.reason;
    const timeoutReason =
      (isCoreError(reason) && reason.type === CoreErrorType.ToolTimeout) ||
      (reason instanceof Error && reason.name === "TimeoutError");
    const timedOut =
      timeoutReason ||
      (!signal?.aborted &&
        (/timed?\s*out|timeout/i.test(message) ||
          (error instanceof Error && error.name === "AbortError")));
    const cancelled = signal?.aborted === true && !timedOut;
    // 传输级失败也带上：4xx/5xx 时 SDK 抛出的 message 里没有 request id。
    const serverRequestId = this.takeServerRequestId(request.trace?.spanId);
    this.logger?.[cancelled ? "info" : "warn"](
      cancelled ? "MCP tool call cancelled" : "MCP tool call failed",
      {
        ...logBase,
        argumentKeys,
        durationMs,
        error: message,
        ...(serverRequestId ? { serverRequestId } : {}),
        errorName: error instanceof Error ? error.name : "unknown",
        status: cancelled ? "cancelled" : "failed",
        timedOut,
        // 耗时贴着预算 ⇒ 是我们掐断的；远小于预算 ⇒ 是对端或网络断的。
        ...(timedOut ? { budgetExhausted: durationMs >= timeoutMs * 0.9 } : {}),
      },
    );
    throw error;
  }
}

export async function reconnectForCall(
  this: McpCallsContext,
  name: string,
  config: McpServerConfig,
): Promise<void> {
  const deferred =
    config.source?.kind === "builtin" &&
    config.onDemandTools &&
    !this.records.get(name)?.status.error;
  this.logger?.[deferred ? "info" : "warn"](
    deferred ? "MCP server starting on demand" : "MCP server reconnecting after lost connection",
    {
      event: "mcp.server.reconnect.started",
      mcpServerName: name,
      status: "started",
      transport: config.type,
    },
  );
  await this.connectServer(name, config);
}

/**
 * 运行期认证恢复：Phase 2 交互授权 → Phase 1 重连 → 原 tool call 最多安全重试一次。
 *
 * 与建连期共用 `runInteractiveOAuthAuthorization`，因此单飞、fencing、caller 预算语义完全一致。
 */
export async function recoverToolCallAuthorization(
  this: McpCallsContext,
  input: {
    deadline: McpDeadline;
    error: unknown;
    expectedDescriptor?: McpCallToolOptions["expectedDescriptor"];
    onProgress?: McpCallToolOptions["onProgress"];
    maxTotalTimeoutMs?: McpCallToolOptions["maxTotalTimeoutMs"];
    record: McpServerRecord;
    request: McpCallToolRequest;
    signal?: AbortSignal;
    timeoutMessage: string;
    trigger: InteractiveAuthorizationTrigger;
  },
): Promise<McpToolCallResult> {
  const { record, request } = input;
  const config = record.config;
  if (config.type === "stdio") throw input.error;
  const oauthConfig = resolveAuthorizationCodeOAuthConfig(config);
  if (!oauthConfig) throw input.error;

  this.logger?.warn("MCP tool call requires OAuth authorization", {
    event: "mcp.oauth.tool_call.authorization_required",
    mcpServerName: request.serverName,
    oauthTriggerReason: input.trigger.reason,
    status: "started",
    toolName: request.toolName,
  });

  const recovery = this.ensureToolCallAuthorizationRecovery({
    config,
    name: request.serverName,
    oauthConfig,
    record,
    trigger: input.trigger,
  });
  const recoveredStatus = await waitWithinMcpDeadline(
    recovery,
    input.deadline,
    input.timeoutMessage,
    input.signal,
  );
  if (recoveredStatus.status !== "connected") {
    throw input.error;
  }

  const revived = this.records.get(request.serverName);
  if (!revived?.client || revived.status.status !== "connected") throw input.error;
  assertCurrentCatalogTool(revived, request, input.expectedDescriptor);
  return await this.callToolOnClient(
    revived.client,
    request,
    remainingMcpDeadlineMs(input.deadline, input.timeoutMessage),
    input.signal,
    pickProgressOptions(input),
  );
}

const MCP_ERROR_CATEGORY =
  /^\s*(ReferenceError|SyntaxError|TypeError|RangeError|TimeoutError|AbortError)\b/u;

export function extractSanitizedMcpErrorSummary(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") continue;
    if (/\S/u.test(block.text)) return MCP_ERROR_CATEGORY.exec(block.text)?.[1] ?? "ToolError";
  }
  return undefined;
}
