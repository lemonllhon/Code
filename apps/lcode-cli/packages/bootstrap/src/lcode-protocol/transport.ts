import type {
  LCodeProtocolError,
  LCodeProtocolMessage,
  LCodeProtocolNotification,
  LCodeProtocolRequest,
  LCodeProtocolRequestId,
  LCodeProtocolResponse,
} from "@lcode/shared";
import {
  PROJECT_NATIVE_INDEPENDENT_SCHEDULING_MARKER,
  PROJECT_NATIVE_METHOD,
  lcodeProtocolMessageSchema,
  lcodeProtocolMethods,
} from "@lcode/shared";
import { V4_METHODS } from "@lcode/shared/lcode-protocol-v4";
import type { Logger } from "@lcode/contracts";
import { getWorkspaceGenerateOperationId } from "./server-operation-signals.js";

/**
 * 只读、无状态且客户端自带 logEpoch/revision 校验的 V4 查询方法：
 * 独立调度避免被长写命令（如 editUserQuery/subscribe）队头阻塞，也不反向阻塞写命令与 stop。
 */
const INDEPENDENT_READ_ONLY_V4_METHODS: ReadonlySet<string> = new Set([
  V4_METHODS.conversationRowsRange,
  V4_METHODS.conversationPlans,
  V4_METHODS.conversationFileChanges,
  V4_METHODS.conversationFileRewindPreview,
  V4_METHODS.backgroundBashOutput,
  V4_METHODS.conversationWorkflowRuns,
  V4_METHODS.conversationWorkflowRunEvents,
]);

type LCodeProtocolOutgoingMessage =
  | LCodeProtocolError
  | LCodeProtocolNotification
  | LCodeProtocolRequest
  | LCodeProtocolResponse;

type LCodeProtocolMessageHandler = (
  message: LCodeProtocolMessage,
) => Promise<LCodeProtocolOutgoingMessage | undefined>;

const PROTOCOL_EOF_DRAIN_MS = 100;

interface LCodeProtocolNdjsonConnectionOptions {
  signal?: AbortSignal;
  /** 主动关闭且原 transport 可用时，先排水；EOF/IO 故障不走此路径。 */
  drainOnAbort?: () => Promise<void> | undefined;
  clearPostResponseMessages?: () => void;
  handleMessage: LCodeProtocolMessageHandler;
  input: NodeJS.ReadableStream;
  logger?: Logger;
  onTransportClosed?: (error: Error) => void;
  output: NodeJS.WritableStream;
  takePostResponseMessages?: (
    requestId: LCodeProtocolRequestId,
  ) => readonly LCodeProtocolOutgoingMessage[];
  takePostResponseBatch?: (requestId: LCodeProtocolRequestId) => {
    readonly messages: readonly LCodeProtocolOutgoingMessage[];
    commit(): boolean;
  } | null;
}

export class LCodeProtocolNdjsonConnection {
  private buffer = "";
  private processing: Promise<void> = Promise.resolve();
  private readonly independentRequests = new Set<Promise<void>>();
  private lastQueuedMessageStarted: Promise<void> = Promise.resolve();
  private readonly generationStarts = new Map<string, Promise<void>>();
  private readonly closedPromise: Promise<void>;
  private resolveClosed!: () => void;
  private rejectClosed!: (error: Error) => void;
  private terminal = false;
  private transportCloseNotified = false;
  private draining = false;
  private drainTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: LCodeProtocolNdjsonConnectionOptions) {
    this.closedPromise = new Promise((resolve, reject) => {
      this.resolveClosed = resolve;
      this.rejectClosed = reject;
    });
  }

  start(): void {
    this.options.input.on("data", this.onData);
    this.options.input.once("end", this.onClose);
    this.options.input.once("close", this.onClose);
    this.options.input.on("error", this.onError);
    this.options.output.on("error", this.onError);
    this.options.signal?.addEventListener("abort", this.onAbort, { once: true });
    // 中文依据：旧 Agent 有原生方法却仍串行排队；部署校验与运行诊断共用这项调度能力标识。
    this.options.logger?.info("LCode Protocol native requests use independent scheduling", {
      event: PROJECT_NATIVE_INDEPENDENT_SCHEDULING_MARKER,
      module: "bootstrap.lcode_protocol",
    });
    if (this.options.signal?.aborted) this.onAbort();
  }

  waitForClose(): Promise<void> {
    return this.closedPromise;
  }

  send(message: LCodeProtocolOutgoingMessage): void {
    if (this.terminal) return;
    try {
      this.options.output.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private readonly onData = (chunk: Buffer | string): void => {
    if (this.terminal || this.draining) return;
    this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        this.dispatchLine(line);
      }
      newlineIndex = this.buffer.indexOf("\n");
    }
  };

  private readonly onClose = (): void => {
    if (this.terminal || this.draining) return;
    const trailing = this.buffer.trim();
    if (trailing.length > 0) {
      this.dispatchLine(trailing);
      this.buffer = "";
    }
    this.draining = true;
    this.notifyTransportClosed(new Error("LCode Protocol client connection closed"));
    // EOF 保留短请求半关闭响应，但挂起 handler 不能让进程永久保活。
    this.drainTimer = setTimeout(() => this.finish(), PROTOCOL_EOF_DRAIN_MS);
    // 探测和原生资源请求不占普通队列；同一个 drain deadline 约束所有在途任务。
    void Promise.all([this.processing, ...this.independentRequests]).then(
      () => this.finish(),
      (error: Error) => this.fail(error),
    );
  };

  private readonly onAbort = (): void => {
    const drain = this.options.drainOnAbort?.();
    if (drain) {
      void drain.then(
        () => {
          this.notifyTransportClosed(new Error("LCode Protocol runtime stopping"));
          this.finish();
        },
        (error: Error) => this.fail(error),
      );
      return;
    }
    this.notifyTransportClosed(new Error("LCode Protocol runtime stopping"));
    this.finish();
  };

  private readonly onError = (error: Error): void => {
    this.notifyTransportClosed(error);
    this.fail(error);
  };

  private notifyTransportClosed(error: Error): void {
    if (this.transportCloseNotified) return;
    this.transportCloseNotified = true;
    this.options.onTransportClosed?.(error);
  }

  private finish(): void {
    if (this.terminal) return;
    this.terminal = true;
    this.detachInput();
    this.options.clearPostResponseMessages?.();
    this.resolveClosed();
  }

  private fail(error: Error): void {
    if (this.terminal) return;
    this.terminal = true;
    this.notifyTransportClosed(error);
    this.detachInput();
    this.options.clearPostResponseMessages?.();
    this.rejectClosed(error);
  }

  private detachInput(): void {
    if (this.drainTimer) clearTimeout(this.drainTimer);
    this.options.input.off("data", this.onData);
    this.options.input.off("end", this.onClose);
    this.options.input.off("close", this.onClose);
    this.options.signal?.removeEventListener("abort", this.onAbort);
    // 错误 listener 保留到流本身结束，吸收已经排入事件循环的迟到 stream error。
  }

  private dispatchLine(line: string): void {
    if (this.terminal) return;
    const message = this.decodeLine(line);
    if (!message) {
      return;
    }
    if ("id" in message && ("result" in message || "error" in message)) {
      // Agent 发出反向 request 前已同步登记 pending response。
      // 若 response 等待“最后一个排队请求开始”，后续普通请求会把等待点推到当前长请求之后，
      // 形成「当前请求等 response、response 等后续请求」的死锁。
      void this.handleMessage(message).catch((error: unknown) => {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      });
      return;
    }
    if (this.shouldBypassProcessingQueue(message)) {
      // 会话停止需等前序普通请求进入 handler。辅助生成取消按 operationId 单独等待。
      void this.lastQueuedMessageStarted
        .then(() => this.handleMessage(message))
        .catch((error: unknown) => {
          this.fail(error instanceof Error ? error : new Error(String(error)));
        });
      return;
    }
    if (
      "id" in message &&
      "method" in message &&
      (message.method === PROJECT_NATIVE_METHOD ||
        message.method === lcodeProtocolMethods.providerTestModelConnectivity ||
        message.method === lcodeProtocolMethods.runtimeCapabilities ||
        message.method === lcodeProtocolMethods.workspaceReadPresentation ||
        message.method === lcodeProtocolMethods.workspaceGenerateText ||
        message.method === lcodeProtocolMethods.workspaceCancelGenerateText ||
        INDEPENDENT_READ_ONLY_V4_METHODS.has(message.method))
    ) {
      // workspace/readPresentation 与无状态 V4 只读查询并行调度，避免与长写命令/冷订阅互相队头阻塞。
      this.dispatchIndependentRequest(message);
      return;
    }
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    this.lastQueuedMessageStarted = started;
    this.processing = this.processing
      .then(async () => {
        const handling = this.handleMessage(message);
        markStarted();
        await handling;
      })
      .catch((error: unknown) => {
        markStarted();
        this.fail(error instanceof Error ? error : new Error(String(error)));
      });
  }

  private dispatchIndependentRequest(message: LCodeProtocolRequest): void {
    const { method } = message;
    const generation =
      method === lcodeProtocolMethods.workspaceGenerateText ||
      method === lcodeProtocolMethods.providerTestModelConnectivity;
    const cancel = method === lcodeProtocolMethods.workspaceCancelGenerateText;
    const operationId =
      generation || cancel ? getWorkspaceGenerateOperationId(message.params) : undefined;
    // 中文依据：静态能力与原生反向请求不能排在可能挂起的前台操作后。
    // 辅助生成等待已经到达的普通配置写入，后续命令不等待辅助模型完成。
    const barrier = cancel
      ? operationId
        ? this.generationStarts.get(operationId)
        : undefined
      : generation
        ? this.processing
        : undefined;

    const started = Promise.withResolvers<void>();
    if (generation && operationId && !this.generationStarts.has(operationId))
      this.generationStarts.set(operationId, started.promise);
    const handling = (barrier ?? Promise.resolve()).then(async () => {
      try {
        const response = this.handleMessage(message);
        started.resolve();
        await response;
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      } finally {
        started.resolve();
        if (operationId && this.generationStarts.get(operationId) === started.promise)
          this.generationStarts.delete(operationId);
      }
    });
    this.independentRequests.add(handling);
    void handling.then(() => this.independentRequests.delete(handling));
  }

  private decodeLine(line: string): LCodeProtocolMessage | null {
    let decoded: unknown;
    try {
      decoded = JSON.parse(line);
    } catch (error) {
      this.options.logger?.warn("LCode Protocol JSON parse failed", {
        error: error instanceof Error ? error.message : String(error),
        event: "lcode_protocol.parse.failed",
        module: "bootstrap.lcode_protocol",
        status: "failed",
      });
      this.sendError("parse-error", -32700, "Parse error");
      return null;
    }

    const parsed = lcodeProtocolMessageSchema.safeParse(decoded);
    if (!parsed.success) {
      this.sendError("invalid-message", -32600, "Invalid LCode Protocol message", {
        issues: parsed.error.issues,
      });
      return null;
    }

    return parsed.data;
  }

  private shouldBypassProcessingQueue(message: LCodeProtocolMessage): boolean {
    // 会话停止要越过正在运行的普通请求，同时保留已有的请求启动顺序。
    return (
      "id" in message && "method" in message && message.method === lcodeProtocolMethods.sessionStop
    );
  }

  private async handleMessage(message: LCodeProtocolMessage): Promise<void> {
    if (this.terminal) return;
    const response = await this.options.handleMessage(message);
    if (response) {
      // 确定性时序：先一次性 take 当前 request 的 outbox，再连续写 response
      // 与 notification。禁止 queueMicrotask/setTimeout 或依赖底层分包先后。
      const postResponseBatch =
        "id" in response && ("result" in response || "error" in response)
          ? (this.options.takePostResponseBatch?.(response.id) ?? {
              messages: this.options.takePostResponseMessages?.(response.id) ?? [],
              commit: () => true,
            })
          : { messages: [], commit: () => true };
      // output EPIPE 可能发生在 subscribe handler 在途期间。fail() 已清过
      // 当时的 outbox，但迟到 handler 仍可能新建 request entry；这里先 take 精确释放，
      // terminal 时不再写 response/initial，避免 close 后引用泄漏或继续写坏流。
      if (this.terminal) return;
      this.send(response);
      for (const postResponseMessage of postResponseBatch.messages) {
        this.send(postResponseMessage);
      }
      // 旧 outbox 在生成 logical frame 时已推进 publisher 水位。这里以
      // Writable.write() 未同步抛错作为“进入本 connection-owned queue”的 admission；
      // 后续异步 EPIPE 会终结整个 connection epoch，旧 subscription 不会在新管道复用。
      if (!this.terminal) postResponseBatch.commit();
    }
  }

  private sendError(id: string, code: number, message: string, data?: unknown): void {
    this.send({
      error: {
        code,
        data,
        message,
      },
      id,
    });
  }
}
