import { AsyncLocalStorage } from "node:async_hooks";
import type { LCodeModelAccountAccess } from "@lcode/shared";
import type { ModelApiCallObservation } from "../telemetry/index.js";
import type { TraceContext } from "../tracing/tracer.js";
import type {
  ModelRequestAdmission,
  ModelRequestSessionType,
  ModelRetryYieldGate,
  ModelRetryBudget,
  ModelStatusSink,
  ModelStreamRecoveryStatus,
} from "./index.js";

/** 仅当前流失败时交给 Core 的未交付输出统计，不包含原文、签名或工具参数。 */
export interface DiscardedStreamOutput {
  readonly reasoningBytes: number;
  readonly textBytes: number;
  readonly providerExecutionObserved: boolean;
}

export interface OutputTokenProbeAttempt {
  readonly candidate: number;
  /** 同次搜索的临时绑定身份，避免配置换代后混用两条出站路由的结果。 */
  readonly route?: { identity?: string; invalidated?: true };
  /** 由出站映射写入，供同一次探测确认参数拒绝。 */
  field?: "max_tokens" | "max_completion_tokens" | "max_output_tokens";
}

/**
 * Runtime 与 Adapter 之间的调用级执行信息。
 *
 * 它不属于业务 ModelRequest，也不允许普通调用方据此改变 Provider 或模型身份。
 * Runtime 只在统一模型调用边界设置，Adapter 在同一异步调用链内读取。
 */
export interface ModelInvocationContext {
  /** Visible prompt of an explicitly selected, foreground Images turn. */
  imageGenerationPrompt?: string;
  metadata?: Record<string, unknown>;
  modelCall?: ModelApiCallObservation;
  modelRequestSessionType?: ModelRequestSessionType;
  /** 重试预算档位；runtime 按 taskType 决定，adapter 据此放宽瞬态失败的放弃条件。 */
  modelRetryBudget?: ModelRetryBudget;
  outputTokenProbe?: OutputTokenProbeAttempt;
  /** 后台提取被拒绝推理参数后，仅在该调用内采用供应商默认推理设置。 */
  omitReasoningOptionMap?: true;
  /** 准入端口；runtime 从 deps 带入，adapter 每次尝试先 acquire。 */
  modelRequestAdmission?: ModelRequestAdmission;
  /** 用户已请求安全切换时，让 Adapter 在下一次旧模型重试前把控制权交回 Core。 */
  shouldYieldRetryToFailover?: ModelRetryYieldGate;
  /** retry-yield 接管失配后恢复旧 selection 时，一次性延续已消耗的有界 retry attempt。 */
  retryAttemptOffset?: number;
  statusSink?: ModelStatusSink;
  traceContext?: TraceContext;
  streamIdleTimeoutRetryNumber?: number;
  streamRecovery?: ModelStreamRecoveryStatus;
  onStreamOutputDiscarded?: (output: DiscardedStreamOutput) => void;
  preserveProviderStreamBoundaries?: boolean;
  /** 正常 Agent 步骤由 Core 持有仅思考续写预算，Adapter 不重放已提交的输出。 */
  allowReasoningOnlyContinuation?: boolean;
  /** 和仅思考共用原轮次续写预算，空白停止也须由 Adapter 先核验终态。 */
  allowBlankStopContinuation?: boolean;
  /** 由 Core 的连续空答计数派生，本次请求禁止叠加空答重试。 */
  emptyStopContinuation?: true;
  refreshRuntimeHeadersBeforeAttempt?: ((input: {
    routingTokens?: {
      input?: number;
      output?: number;
      total?: number;
      quality: "bound" | "estimated";
    };
    routingCompatibilityKey?: string;
    accountAccess?: LCodeModelAccountAccess;
    attempt: number;
    reason?: "model-request";
    abortSignal?: AbortSignal;
    providerId: string;
    modelId: string;
    traceContext?: TraceContext;
  }) => Promise<{
    headersApplied: boolean;
    requestAuth?: ModelRequestAuth;
  }>) & { routeApiKeys?: boolean };
}

/** Adapter 为单个物理请求 attempt 使用的动态鉴权材料。 */
export interface ModelRequestAuth {
  desktopApiRelay?: true;
  routingFeedback?: boolean;
  baseURL?: string;
  protocol?: "anthropic-messages" | "openai-chat-completions" | "openai-responses";
  apiKey?: string;
  headers?: Record<string, string>;
}

export interface ModelRequestAuthSourceInput {
  attempt: number;
  abortSignal?: AbortSignal;
  providerId: string;
  modelId: string;
  traceContext?: TraceContext;
}

/** Model 创建时绑定、在每个物理请求 attempt 前解析的执行作用域鉴权来源。 */
export interface ModelRequestAuthSource {
  resolve(input: ModelRequestAuthSourceInput): Promise<ModelRequestAuth | undefined>;
}

export interface ModelRequestDependencies {
  /** 属性存在表示当前 Model 必须取得请求级鉴权；Source 缺失同样 fail-closed。 */
  requestAuth?: {
    source?: ModelRequestAuthSource;
  };
}

const modelInvocationStorage = new AsyncLocalStorage<ModelInvocationContext>();

export function getCurrentModelInvocationContext(): ModelInvocationContext | undefined {
  return modelInvocationStorage.getStore();
}

export function runWithModelInvocationContext<T>(context: ModelInvocationContext, run: () => T): T {
  const result = modelInvocationStorage.run(context, run);
  if (!isAsyncIterable(result)) return result;

  const source = result;
  return {
    [Symbol.asyncIterator]() {
      // 原因：原生压缩包装在迭代器工厂内才创建实际流；工厂也须恢复上下文，
      // 否则 OAuth 鉴权、准入和追踪会在 Runner 冻结请求前丢失。
      const iterator = modelInvocationStorage.run(context, () => source[Symbol.asyncIterator]());
      return {
        next: (value?: unknown) =>
          modelInvocationStorage.run(context, () => iterator.next(value as never)),
        return: (value?: unknown) =>
          modelInvocationStorage.run(context, () =>
            iterator.return
              ? iterator.return(value as never)
              : Promise.resolve({ done: true, value }),
          ),
        throw: (error?: unknown) =>
          modelInvocationStorage.run(context, () =>
            iterator.throw ? iterator.throw(error) : Promise.reject(error),
          ),
      };
    },
  } as T;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Symbol.asyncIterator in value &&
    typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function"
  );
}
