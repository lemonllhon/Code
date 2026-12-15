import { createExecdLeasePool, type ExecdLeasePool } from "@lcode/adapters/exec";
import {
  lcodeProtocolMethods,
  lcodeProtocolNotifications,
  lcodeWorkspaceReadIdleStateResultSchema,
  PROJECT_NATIVE_METHOD,
} from "@lcode/shared";
import { ExecdLifecycleGovernor } from "./execd-lifecycle-governor.js";
import { ProjectNativeServer } from "./project-native-server.js";
import {
  collectResidencySessionIds,
  collectServerMemoryDiagnostics,
  isSessionProtectedForExecd,
} from "./server-memory-diagnostics.js";
import { createLspConnectionObserver } from "./lsp-connections.js";
import {
  cleanupClientRequest,
  rejectClientRequest,
  requestClient,
  resolveClientRequest,
  type LCodeProtocolOutboundMessage,
  type ProtocolClientRequestState,
} from "./server-client-requests.js";
import { dispatchRequest, type LCodeProtocolPostResponseBatch } from "./server-dispatch.js";
import { runProtocolOperation } from "./server-operation-signals.js";

import type { BrowserControlPort } from "@lcode/contracts";
import { InMemoryWorkspaceHookPolicyProvider } from "@lcode/core";
import type {
  LCodeProtocolError,
  LCodeProtocolMessage,
  LCodeProtocolMethod,
  LCodeProtocolRequest,
  LCodeProtocolRequestId,
  LCodeProtocolResponse,
} from "@lcode/shared";

import { ProtocolRuntimeResources } from "./runtime-resources.js";
import { activateSessionForResume } from "./server-operations.js";
import { isResourceCleanupRequest } from "./shutdown-admission.js";
import { createProtocolWorkflowRunOwnerRouter } from "./workflow-run-owner-router.js";

import { createInMemorySessionEventStore } from "@lcode/contracts";
import {
  resolveV4InteractionRegistryOptionsFromEnv,
  V4InteractionRegistry,
} from "../lcode-protocol-v4/interaction-registry.js";
import { createProtocolBrowserControlBroker } from "./browser-control-broker.js";
import {
  createProtocolLogger,
  isErrorResponse,
  isNotification,
  isRequest,
  isResponse,
  ProtocolRequestError,
  toProtocolError,
  type LCodeProtocolAgentDependencies,
  type LCodeProtocolAgentServerContext,
  type LCodeProtocolClientRequestOptions,
  type LCodeProtocolSessionRecord,
  type ParamsSchema,
} from "./server-types.js";
import { createSessionResidentPoolHost } from "./session-residency.js";
import {
  DEFAULT_SESSION_RESIDENT_HIGH_WATER_COUNT,
  SessionResidentPool,
} from "./session-resident-pool.js";
import { createConversationV4Gateway } from "./v4-bridge.js";
import { isWorkspaceIdle } from "./workspace-idle-state.js";

export type { LCodeProtocolAgentDependencies, LCodeProtocolSessionRecord };

export class LCodeProtocolAgentServer {
  private readonly clientRequests: ProtocolClientRequestState = {
    pendingClientRequests: new Map(),
    nextClientRequestId: 1,
  };
  private readonly runtimeResources: ProtocolRuntimeResources;
  private shutdownPromise?: Promise<void>;
  private draining = false;
  private workspaceIdleNoticePending = false;
  readonly browserControlPort: BrowserControlPort;
  /**
   * 官方 MCP 身份头端口所需的最小上下文。
   * MCP 连接池的构造早于 server，需要在 server 就绪后回填闭包持有的引用——
   * 与 v4Gateway 同样的构造顺序收口方式。只暴露 requestClient，不外泄整个 context。
   */
  get officialMcpAuthRequestContext(): Pick<LCodeProtocolAgentServerContext, "requestClient"> {
    return this.context;
  }
  private readonly context: LCodeProtocolAgentServerContext;
  private readonly execdLeasePool: ExecdLeasePool;
  private readonly ownsExecdLeasePool: boolean;
  readonly execdGovernor: ExecdLifecycleGovernor;
  private readonly projectNativeServer: ProjectNativeServer;
  private readonly logger;
  private readonly pluginOperationControllers = new Map<string, AbortController>();
  private readonly workspaceGenerateTextControllers = new Map<string, AbortController>();
  /**
   * subscribe initial frame 按 JSON-RPC request id 隔离。connection 必须先 take，
   * 再写 response line，最后按数组顺序写 notification，不能靠 microtask 猜时序。
   */
  private readonly postResponseOutbox = new Map<
    LCodeProtocolRequestId,
    LCodeProtocolPostResponseBatch
  >();

  constructor(deps: LCodeProtocolAgentDependencies) {
    this.logger = createProtocolLogger(deps);
    const notify: LCodeProtocolAgentServerContext["notify"] = (message) =>
      this.clientRequests.messageSink?.(message);
    const onLspConnection = createLspConnectionObserver({ notify, logger: this.logger });
    this.ownsExecdLeasePool = deps.execdLeasePool === undefined;
    this.execdLeasePool =
      deps.execdLeasePool ??
      createExecdLeasePool({
        onLifecycleEvent: (event) => this.execdGovernor?.recordLifecycleEvent(event),
      });
    this.execdGovernor = new ExecdLifecycleGovernor({
      ...deps.execdGovernorOptions,
      leasePool: deps.execdGovernorOptions?.leasePool ?? this.execdLeasePool,
      canEvaluate:
        deps.execdGovernorOptions?.canEvaluate ??
        (() => !this.draining && (this.context.sessionResidentPool?.isIdle(0) ?? true)),
      logger: deps.execdGovernorOptions?.logger ?? this.logger,
    });
    this.runtimeResources = new ProtocolRuntimeResources((options) =>
      deps.createLCodeApp({
        execdLeasePool: this.execdLeasePool,
        isExecdLifecycleProtected: () =>
          isSessionProtectedForExecd(this.context, options?.sessionId),
        ...options,
        onLspConnection,
      }),
    );
    const resolvedDeps = {
      ...deps,
      createLCodeApp: this.runtimeResources.create,
      // 默认 turn 窗口保留策略。
      createSessionEventStore:
        deps.createSessionEventStore ?? (() => createInMemorySessionEventStore()),
      workspaceHookPolicyProvider:
        deps.workspaceHookPolicyProvider ?? new InMemoryWorkspaceHookPolicyProvider(),
    };
    const sessions = new Map<string, LCodeProtocolSessionRecord>();
    const request: LCodeProtocolAgentServerContext["requestClient"] = (
      method,
      params,
      schema,
      options,
    ) => this.requestClient(method, params, schema, options);
    this.projectNativeServer = ProjectNativeServer.forProtocol(request, deps.env, onLspConnection, {
      execdLeasePool: this.execdLeasePool,
      onIdleOwnerEvicted: () => this.notifyWorkspaceIdleIfReady(),
      logger: this.logger,
    });
    // 原逐 record broker 与共享 node_repl 注册表分裂；先创建稳定宿主，再统一注入。
    this.browserControlPort = createProtocolBrowserControlBroker({
      sessions,
      requestClient: request,
    });
    this.context = {
      assertServing: () => this.runtimeResources.assertServing(),
      deps: resolvedDeps,
      logger: this.logger,
      appRuntimePreferences: {
        askUserQuestionAutoResolutionEnabled: true,
        modelIoFullRetentionEnabled: false,
        // 动态工作流灰度门 fail-closed：Host 必须显式 workspace/updateDynamicWorkflowPolicy
        // 才开启。
        dynamicWorkflowEnabled: false,
      },
      notify,
      requestClient: request,
      sessions,
      browserControlPort: this.browserControlPort,
      execdGovernor: this.execdGovernor,
      projectNativeServer: this.projectNativeServer,
      // 交互应答登记表（broker 反向请求 × v4 resolveInteraction 命令的汇合点）。
      v4Interactions: new V4InteractionRegistry(
        resolveV4InteractionRegistryOptionsFromEnv(deps.env ?? process.env),
      ),
    };
    this.context.createWorkflowRunOwnerRouter = (sourceSessionId, workspace) =>
      createProtocolWorkflowRunOwnerRouter(
        this.context,
        sourceSessionId,
        workspace,
        async (sessionId, ownerWorkspace) =>
          (await activateSessionForResume(this.context, { sessionId, workspace: ownerWorkspace }))
            .record,
      );
    // v4 通道：gateway 闭包持有 context 做帧出口与命令副作用，构造完立即挂回。
    this.context.v4Gateway = createConversationV4Gateway(this.context);
    const sessionResidentTargetCount =
      deps.sessionResidentPoolOptions?.targetCount ?? deps.sessionResidentTargetCount;
    const sessionResidentHighWaterCount =
      deps.sessionResidentPoolOptions?.highWaterCount ??
      (sessionResidentTargetCount === undefined
        ? undefined
        : Math.max(DEFAULT_SESSION_RESIDENT_HIGH_WATER_COUNT, sessionResidentTargetCount));
    // 单 CLI resident session 池：协议 request release 主动收敛，资源 sampler 只作兜底。
    this.context.sessionResidentPool = new SessionResidentPool(
      createSessionResidentPoolHost(this.context),
      {
        ...deps.sessionResidentPoolOptions,
        // legacy target 曾同时覆盖 high/low，导致迟滞窗口塌为 0；只覆盖 low。
        // 仅配置 target 且超过默认 high 时抬升隐式 high，显式非法组合仍由 pool 拒绝。
        highWaterCount: sessionResidentHighWaterCount,
        targetCount: sessionResidentTargetCount,
        onDeactivationSettled: () => this.notifyWorkspaceIdleIfReady(),
      },
    );
  }

  /** 低频 sampler 兜底入口；正常收敛由每个协议 request 的 operation lease 释放触发。 */
  rebalanceResidentSessions(): void {
    this.context.sessionResidentPool?.rebalance();
    this.notifyWorkspaceIdleIfReady();
  }

  /** 借 60s 资源采样节拍执行 lcode-execd 四阶弹性瘦身与原子休眠。 */
  async rebalanceExecdLifecycle(): Promise<void> {
    await this.execdGovernor.evaluateTick();
  }

  /**
   * 借同一 60s 节拍做 event store 的时间兜底淘汰：
   * subagent 子 session 只有一个 turn，等不到下一个 turn_started，只能按时间清。返回淘汰条数。
   */
  pruneSessionEventStores(nowMs: number = Date.now()): number {
    let evicted = 0;
    for (const record of this.context.sessions.values()) {
      evicted += record.eventStore.pruneTransientEvents?.(nowMs) ?? 0;
    }
    return evicted;
  }

  /** 同一 60s 节拍：释放已终态、无订阅者、无 record 的 detached subagent child publisher。 */
  pruneDetachedChildPublishers(nowMs: number = Date.now()): number {
    return this.context.v4Gateway?.pruneDetachedChildPublishers(nowMs) ?? 0;
  }

  /**
   * 内存诊断计数器，随 60s 资源采样写本地日志。
   * 只读 Map.size / 数组长度，不触碰 session 状态；持久化 event store 不提供 getStats 时计 0。
   */
  collectMemoryDiagnostics(): Record<string, number> {
    return collectServerMemoryDiagnostics(this.context);
  }

  setNotificationSink(sink: (message: LCodeProtocolOutboundMessage) => void): void {
    this.runtimeResources.assertServing();
    this.clientRequests.clientDisconnectError = undefined;
    this.clientRequests.messageSink = sink;
  }

  disconnectClient(error: Error): void {
    this.clientRequests.clientDisconnectError = error;
    // 连接关闭后反向请求已不可能收到响应，必须先结束 pending，
    // 否则正在物化 Session 的 handler 会阻塞 connection 的关闭流程。
    const pendingRequests = new Set(this.clientRequests.pendingClientRequests.values());
    for (const pending of pendingRequests) {
      cleanupClientRequest(this.clientRequests, pending);
      pending.reject(error);
    }
  }

  /** 进程资源关闭，不使用会删除产品会话/发布 session.removed 的 session/close。 */
  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.draining = true;
    const closeContext = this.context.deps.readShutdownContext?.();
    this.logger?.info("Protocol admission revoked", {
      ...closeContext,
      event: "lcode_protocol.close.phase",
      phase: "quiescing",
      sessionCount: this.context.sessions.size,
    });
    this.shutdownPromise = Promise.all([
      this.runtimeResources.close(closeContext),
      this.projectNativeServer.close(),
    ])
      .then(async () => {
        if (this.ownsExecdLeasePool) await this.execdLeasePool.close();
      })
      .catch((error) => {
        this.shutdownPromise = undefined;
        throw error;
      })
      .finally(() => {
        // 原实现第一拍断开 reverse RPC，checkout/Browser 收尾尚未发出就失去原连接。
        this.disconnectClient(new Error("LCode Protocol runtime stopping"));
        this.clientRequests.messageSink = undefined;
        this.clearPostResponseMessages();
        this.logger?.info("Protocol resource drain settled", {
          ...closeContext,
          event: "lcode_protocol.close.phase",
          phase: "transport-closed",
        });
      });
    const error = new Error("LCode Protocol runtime stopping");
    for (const controller of this.pluginOperationControllers.values()) controller.abort(error);
    for (const controller of this.workspaceGenerateTextControllers.values())
      controller.abort(error);
    for (const record of this.context.sessions.values()) {
      record.activeAbortController?.abort(error);
      try {
        record.unsubscribe?.();
      } catch {
        this.logger?.warn("Session unsubscribe failed during protocol shutdown", {
          event: "lcode_protocol.session.unsubscribe.failed",
        });
      }
    }
    return this.shutdownPromise;
  }

  /** app drain 有界结束后释放投影；即使某个 app.close 挂起也必须执行。 */
  disposeProjections(): void {
    this.context.v4Gateway?.dispose();
    this.context.sessions.clear();
  }

  /** 一次性取走某 request 的 post-response messages；重复 take 返回空数组。 */
  takePostResponseMessages(requestId: LCodeProtocolRequestId): LCodeProtocolOutboundMessage[] {
    const batch = this.takePostResponseBatch(requestId);
    batch?.commit();
    return [...(batch?.messages ?? [])];
  }

  /** production NDJSON 取完整 batch；只有全部 write 成功后才调 commit。 */
  takePostResponseBatch(requestId: LCodeProtocolRequestId): LCodeProtocolPostResponseBatch | null {
    const batch = this.postResponseOutbox.get(requestId) ?? null;
    this.postResponseOutbox.delete(requestId);
    return batch;
  }

  /** connection close / server dispose 时释放尚未写出的 initial frame 引用。 */
  clearPostResponseMessages(): void {
    this.postResponseOutbox.clear();
  }

  async handleMessage(
    message: LCodeProtocolMessage,
  ): Promise<LCodeProtocolError | LCodeProtocolResponse | undefined> {
    // 已登记反向请求的 ACK 是旧资源结算证据，closing 不能拒绝它。
    if (isResponse(message)) {
      resolveClientRequest(this.clientRequests, message.id, message.result);
      return undefined;
    }
    if (isErrorResponse(message)) {
      rejectClientRequest(
        this.clientRequests,
        message.id,
        new ProtocolRequestError(message.error.code, message.error.message, message.error.data),
      );
      return undefined;
    }
    if (isRequest(message)) {
      this.runtimeResources.assertServing();
      return await this.handleRequest(message);
    }
    if (isNotification(message)) {
      if (message.method === lcodeProtocolNotifications.lspConfigChanged) {
        // 先刷新本进程 project-native 目标 LSP，再同步活跃会话的 LiveLsp 与工具表，避免同进程多项目重探读到旧代次。
        const refreshNative = this.projectNativeServer.refreshLsp().catch(() => undefined);
        void refreshNative.finally(() => void this.runtimeResources.refreshLsp());
        return undefined;
      }
      this.logger?.debug("LCode Protocol notification ignored", {
        event: "lcode_protocol.notification.ignored",
        method: message.method,
        module: "bootstrap.lcode_protocol",
      });
    }
    return undefined;
  }

  private async handleRequest(
    request: LCodeProtocolRequest,
  ): Promise<LCodeProtocolError | LCodeProtocolResponse> {
    // request id 可在前一请求完成后复用；新请求不能继承未消费的旧 outbox。
    this.postResponseOutbox.delete(request.id);
    let releaseResidencyOperation: (() => void) | undefined;
    try {
      // subscribe hydration、workspace 配置与 resume 都可能跨 await。若只看
      // session 当前状态，sampler 会在 handler 持有旧 record 时把它关闭。进程级 lease
      // 覆盖整个 request；能识别的 sessionIds 额外用于冷恢复闸门与 LRU touch。
      const result = await runProtocolOperation(this.dispatchHost, request, async (signal) => {
        // 静态探活和取消无需访问任何会话，不能等待可能停滞的驻留切换。
        if (
          request.method !== lcodeProtocolMethods.runtimeCapabilities &&
          request.method !== lcodeProtocolMethods.workspaceCancelGenerateText
        ) {
          releaseResidencyOperation = await this.context.sessionResidentPool?.acquireOperation(
            collectResidencySessionIds(request.params),
          );
        }
        signal?.throwIfAborted();
        return this.dispatchRequest(request, signal);
      });
      if (request.method === lcodeProtocolMethods.workspaceReadIdleState) {
        this.workspaceIdleNoticePending =
          !lcodeWorkspaceReadIdleStateResultSchema.parse(result).idle;
      }
      return this.ok(request.id, result);
    } catch (error) {
      this.postResponseOutbox.delete(request.id);
      const protocolError = toProtocolError(error);
      return this.fail(request.id, protocolError.code, protocolError.message, protocolError.data);
    } finally {
      releaseResidencyOperation?.();
      this.notifyWorkspaceIdleIfReady();
    }
  }

  private dispatchRequest(request: LCodeProtocolRequest, signal?: AbortSignal) {
    if (request.method === PROJECT_NATIVE_METHOD)
      return this.projectNativeServer.call(request.params);
    return dispatchRequest(this.dispatchHost, request, signal);
  }

  private get dispatchHost() {
    return {
      context: this.context,
      postResponseOutbox: this.postResponseOutbox,
      pluginOperationControllers: this.pluginOperationControllers,
      workspaceGenerateTextControllers: this.workspaceGenerateTextControllers,
      runtimeResources: this.runtimeResources,
    };
  }

  private notifyWorkspaceIdleIfReady(): void {
    if (!this.workspaceIdleNoticePending || this.draining || !isWorkspaceIdle(this.dispatchHost, 0))
      return;
    // 会话卸载与进程回收分属两个 owner。CLI 仅提示同代 Host 重验，不能自己退出。
    this.workspaceIdleNoticePending = false;
    this.context.notify({ method: lcodeProtocolNotifications.workspaceIdle, params: {} });
  }

  private ok(id: LCodeProtocolRequestId, result: unknown): LCodeProtocolResponse {
    return { id, result };
  }

  private fail(
    id: LCodeProtocolRequestId,
    code: number,
    message: string,
    data?: unknown,
  ): LCodeProtocolError {
    return { error: { code, data, message }, id };
  }

  private requestClient<T>(
    method: LCodeProtocolMethod,
    params: unknown,
    resultSchema: ParamsSchema<T>,
    options?: LCodeProtocolClientRequestOptions,
  ): Promise<T> {
    if (this.draining) {
      if (options?.purpose !== "resource_cleanup") this.runtimeResources.assertServing();
      if (!isResourceCleanupRequest(method, params))
        throw new Error("Invalid resource cleanup request");
    }
    return requestClient(this.clientRequests, method, params, resultSchema, options);
  }
}
