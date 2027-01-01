// ============================================================
// Vercel AI SDK model runner
// ============================================================

import type {
  Logger,
  Model,
  ModelOptions,
  ModelRequestAuthSourceInput,
  ModelRequestDependencies,
  ModelStatusSink,
  ModelStreamEvent,
  ModelTextResult,
  PhysicalRequestAccountingPort,
  ResolvedModelOptions,
} from "@lcode/contracts";
import {
  ModelErrorCode,
  ModelProtocolError,
  ModelRetryBudget,
  getCurrentModelInvocationContext,
} from "@lcode/contracts";
import { type RegistryModelConfig, type RegistryProviderConfig } from "@lcode/provider";
import {
  AiSdkModelExecution,
  type AiSdkModelExecutionConfig,
  type AiSdkNetworkConfig,
  type EnvRecord,
} from "./model-execution.js";
import { createModel, type ModelExecutionRequest } from "./model.js";
import { isStandardModelSpeed } from "./model-speed-observation.js";
import { withNativeCompaction } from "./native-compaction-model.js";
import { resolveNativeCompactionCapability } from "./native-compaction-scope.js";
import {
  boundModelProperties,
  requireMaxOutputTokens,
  hasRequestAuth,
  assertSameBoundModel,
  assertTextModelEndpoint,
  projectStreamRequest,
  projectRequestHistory,
} from "./runner-model-request.js";
import {
  resolveAiSdkModelRetryOptions,
  type AiSdkModelRetryOptions,
  type ResolvedAiSdkModelRetryOptions,
} from "./retry-policy.js";
import { runGenerateText } from "./runner-generate.js";
import {
  defaultRuntime,
  type AiSdkModelRuntime,
  type AiSdkModelTextRequest,
  type ResolvedAiSdkModel,
  type ResolveRunnerModel,
} from "./runner-runtime.js";
import { runStreamText } from "./runner-stream.js";
import { DEFAULT_MODEL_STREAM_IDLE_TIMEOUT_MS } from "./stream-idle-timeout.js";

export type { AiSdkModelRetryOptions } from "./retry-policy.js";
export { normalizeUsage, toModelStreamEvent } from "./runner-normalization.js";
export type {
  AiSdkGenerateTextOptions,
  AiSdkGenerateTextResult,
  AiSdkModelRuntime,
  AiSdkModelTextRequest,
  AiSdkStreamTextOptions,
  AiSdkStreamTextResult,
} from "./runner-runtime.js";

export interface AiSdkModelAdapterOptions {
  routingQuotaDirectory?: AiSdkModelExecutionConfig["routingQuotaDirectory"];
  defaultHeaders?: AiSdkModelExecutionConfig["defaultHeaders"];
  network?: AiSdkNetworkConfig;
  runtime?: AiSdkModelRuntime;
  env?: EnvRecord;
  debugDir?: string;
  logger?: Logger;
  retry?: AiSdkModelRetryOptions;
  statusSink?: ModelStatusSink;
  streamIdleTimeoutMs?: number;
  modelIoFullRetentionEnabled?: boolean;
}

export interface CreateAiSdkModelOptions {
  providerId: string;
  modelId: string;
  providerConfig: RegistryProviderConfig;
  /** 创建 Model 时冻结的保存代次。后续请求不得再读。 */
  providerSaveGeneration?: string;
  modelConfig: RegistryModelConfig;
  displayName?: string;
  options?: ModelOptions;
  requestDependencies?: ModelRequestDependencies;
}

export class AiSdkModelAdapter {
  private readonly execution: AiSdkModelExecution;
  private readonly runtime: AiSdkModelRuntime;
  private readonly env: EnvRecord;
  private readonly debugDir?: string;
  private readonly logger?: Logger;
  private readonly retry: ResolvedAiSdkModelRetryOptions;
  private statusSink?: ModelStatusSink;
  private physicalRequestAccounting?: PhysicalRequestAccountingPort;
  private readonly streamIdleTimeoutMs: number;
  private modelIoFullRetentionEnabled: boolean;

  constructor(options: AiSdkModelAdapterOptions) {
    this.execution = new AiSdkModelExecution(
      {
        defaultHeaders: options.defaultHeaders,
        // bootstrap 的共享目录必须贯穿 adapter，否则各会话会持有互不一致的冷却事实。
        routingQuotaDirectory: options.routingQuotaDirectory,
        ...(options.network ? { network: options.network } : {}),
        ...(options.env ? { env: options.env } : {}),
      },
      options.logger ? { logger: options.logger } : {},
    );
    this.runtime = options.runtime ?? defaultRuntime;
    this.env = options.env ?? process.env;
    this.debugDir = options.debugDir;
    this.logger = options.logger;
    this.retry = resolveAiSdkModelRetryOptions(options.retry, this.env);
    this.statusSink = options.statusSink;
    this.streamIdleTimeoutMs = options.streamIdleTimeoutMs ?? DEFAULT_MODEL_STREAM_IDLE_TIMEOUT_MS;
    this.modelIoFullRetentionEnabled = options.modelIoFullRetentionEnabled ?? false;
  }

  setModelIoFullRetentionEnabled(enabled: boolean): void {
    this.modelIoFullRetentionEnabled = enabled;
  }

  dispose(): void {
    this.execution.dispose();
  }

  disposeAndWait(): Promise<void> {
    return this.execution.disposeAndWait();
  }

  setPhysicalRequestAccounting(accounting: PhysicalRequestAccountingPort): void {
    if (this.physicalRequestAccounting && this.physicalRequestAccounting !== accounting) {
      throw new Error("Physical request accounting is already bound to this adapter.");
    }
    if (this.physicalRequestAccounting === accounting) return;
    this.physicalRequestAccounting = accounting;
    this.addStatusSink(accounting);
  }

  addStatusSink(sink: ModelStatusSink): void {
    const current = this.statusSink;
    if (!current || current === sink) {
      this.statusSink = sink;
      return;
    }
    this.statusSink = {
      async publish(event) {
        // 多个 sink 必须独立执行：任一 sink 失败不得连带影响其他 sink，
        // 也不能阻塞原有调用链。
        const results = await Promise.allSettled([
          Promise.resolve().then(() => current.publish(event)),
          Promise.resolve().then(() => sink.publish(event)),
        ]);
        const failed = results.find(
          (result): result is PromiseRejectedResult => result.status === "rejected",
        );
        if (failed) throw failed.reason;
      },
    };
  }

  createModel(options: CreateAiSdkModelOptions): Model {
    const boundResolution = this.execution.bindModel({
      providerId: options.providerId,
      modelId: options.modelId,
      providerConfig: options.providerConfig,
      ...(options.providerSaveGeneration === undefined
        ? {}
        : { providerSaveGeneration: options.providerSaveGeneration }),
      supportsJsonSchemaOutput: options.modelConfig.properties.supportsJsonSchemaOutput,
      optionSpecs: options.modelConfig.optionSpecs,
    });
    const properties = options.modelConfig.properties;
    const resolved = {
      ...boundResolution.resolved,
      properties,
      ...(options.providerConfig.access.type === "zhipu-account"
        ? { accountAccess: options.providerConfig.access }
        : {}),
    };
    const optionSpecs = options.modelConfig.optionSpecs;
    const defaultSpeed = optionSpecs.speed?.values.find(isStandardModelSpeed);
    const toLegacyRequest = (request: ModelExecutionRequest): AiSdkModelTextRequest => {
      const context = getCurrentModelInvocationContext();
      const {
        refreshRuntimeHeadersBeforeAttempt: contextRefreshRuntimeHeadersBeforeAttempt,
        ...invocationContext
      } = context ?? {};
      const shouldAttachReasoningTelemetry =
        request.options.reasoningLevel !== undefined && !context?.omitReasoningOptionMap;
      const selectedReasoningLevel = request.options.reasoningLevel;
      const requestAuthDependency = options.requestDependencies?.requestAuth;
      const requestAuthRequired = requestAuthDependency !== undefined;
      // API Key 仅在 SSH 协商端口时解析出口，普通本地调用沿用静态鉴权。
      let desktopApiRoute: boolean | undefined;
      const refreshRuntimeHeadersBeforeAttempt = requestAuthRequired
        ? async (input: ModelRequestAuthSourceInput) => {
            const requestAuth = await requestAuthDependency?.source?.resolve(input);
            if (!hasRequestAuth(requestAuth)) {
              throw new ModelProtocolError(
                ModelErrorCode.ModelRequestAuthMissing,
                `Model request auth is unavailable: ${resolved.providerId}/${resolved.modelId}`,
              );
            }
            return { headersApplied: true, requestAuth };
          }
        : options.providerConfig.access.type === "zhipu-account" ||
            options.providerConfig.access.type === "oauth-account"
          ? (contextRefreshRuntimeHeadersBeforeAttempt ??
            (async () => {
              throw new ModelProtocolError(
                ModelErrorCode.ModelRequestAuthMissing,
                `Account model request auth is unavailable: ${resolved.providerId}/${resolved.modelId}`,
              );
            }))
          : contextRefreshRuntimeHeadersBeforeAttempt?.routeApiKeys
            ? async (input: Parameters<typeof contextRefreshRuntimeHeadersBeforeAttempt>[0]) => {
                if (desktopApiRoute === false) return { headersApplied: true, requestAuth: {} };
                const result = await contextRefreshRuntimeHeadersBeforeAttempt(input);
                const relayed = result.requestAuth?.desktopApiRelay === true;
                // 首次物理尝试锁定出口。断线后不能把可能已经到达厂商的请求改在另一设备重发。
                if (desktopApiRoute === true && !relayed) {
                  throw new ModelProtocolError(
                    ModelErrorCode.ModelRequestAuthMissing,
                    "Desktop model connection unavailable.",
                  );
                }
                desktopApiRoute = relayed;
                return result;
              }
            : undefined;
      return {
        messages: request.messages,
        tools: request.tools,
        // 根因：toLegacyRequest 此前遗漏 request.toolChoice，导致收口步 toolChoice="none" 无法传递至 createStreamTextOptions/createGenerateTextOptions。
        // 修复依据：原样透传 toolChoice 并在下游按 provider 协议序列化。
        ...(request.toolChoice !== undefined ? { toolChoice: request.toolChoice } : {}),
        responseJsonSchema: request.responseJsonSchema,
        abortSignal: request.abortSignal,
        maxOutputTokens: request.options.maxOutputTokens,
        selectedSpeed: request.options.speed ?? null,
        ...invocationContext,
        defaultSpeed,
        ...(shouldAttachReasoningTelemetry
          ? {
              modelCall: {
                ...invocationContext.modelCall,
                reasoning: {
                  ...invocationContext.modelCall?.reasoning,
                  // 过去按 none/off 等档位名称猜测 enabled/disabled，导致 Telemetry
                  // 把 Provider 方言当成统一语义。这里只记录请求实际选择的公开档位。
                  ...(selectedReasoningLevel ? { requestedLevel: selectedReasoningLevel } : {}),
                },
              },
            }
          : {}),
        ...(refreshRuntimeHeadersBeforeAttempt
          ? {
              refreshRuntimeHeadersBeforeAttempt: (input) =>
                refreshRuntimeHeadersBeforeAttempt({
                  ...input,
                  ...(options.providerConfig.access.type === "zhipu-account" ||
                  options.providerConfig.access.type === "oauth-account"
                    ? { accountAccess: options.providerConfig.access }
                    : {}),
                }),
            }
          : {}),
      };
    };
    const resolveForRequest = (
      request: AiSdkModelTextRequest,
      optionValues: ResolvedModelOptions,
    ): ResolveRunnerModel => {
      const requestedMaximum = requireMaxOutputTokens(optionValues);
      return (requestAuth, speed = optionValues.speed, maxOutputTokens = requestedMaximum) => {
        const binding = boundResolution.resolveRequest({
          options: {
            maxOutputTokens,
            reasoningLevel: optionValues.reasoningLevel,
            ...(speed ? { speed } : {}),
          },
          requestAuth,
        });
        return {
          ...(request.refreshRuntimeHeadersBeforeAttempt
            ? assertSameBoundModel(resolved, binding)
            : binding),
          properties,
          ...(options.providerConfig.access.type === "zhipu-account"
            ? { accountAccess: options.providerConfig.access }
            : {}),
        };
      };
    };
    return withNativeCompaction(
      createModel({
        providerId: resolved.providerId,
        modelId: resolved.modelId,
        displayName: options.displayName,
        properties: boundModelProperties(properties, options.providerConfig.access),
        optionSpecs: {
          maxOutputTokens: optionSpecs.maxOutputTokens,
          reasoningLevel: optionSpecs.reasoningLevel,
          ...(optionSpecs.speed ? { speed: optionSpecs.speed } : {}),
        },
        options: options.options,
        executor: {
          generateText: (request) => {
            assertTextModelEndpoint(resolved);
            const legacyRequest = toLegacyRequest(request);
            return this.generateTextWithResolved(
              legacyRequest,
              resolved,
              resolveForRequest(legacyRequest, request.options),
            );
          },
          streamText: (request) => {
            const legacyRequest = toLegacyRequest(
              projectStreamRequest(
                request,
                resolved,
                options.providerConfig.access,
                properties.supportsResponsesImageGeneration,
                getCurrentModelInvocationContext()?.imageGenerationPrompt,
              ),
            );
            return this.streamTextWithResolved(
              legacyRequest,
              resolved,
              resolveForRequest(legacyRequest, request.options),
            );
          },
        },
      }),
      resolveNativeCompactionCapability({
        ...options,
        dynamicAuth: Boolean(options.requestDependencies?.requestAuth),
      }),
    );
  }

  private generateTextWithResolved(
    request: AiSdkModelTextRequest,
    resolved: ResolvedAiSdkModel,
    resolveModel: ResolveRunnerModel,
  ): Promise<ModelTextResult> {
    const projectedRequest = projectRequestHistory(request, resolved);
    return runGenerateText({
      debugDir: this.debugDir,
      env: this.env,
      logger: this.logger,
      request: projectedRequest,
      resolveModel,
      resolved,
      retry: this.retry,
      runtime: this.runtime,
      statusSink: this.statusSink,
      physicalRequestAccounting: this.physicalRequestAccounting,
      modelIoFullRetentionEnabled: this.modelIoFullRetentionEnabled,
    });
  }

  private async *streamTextWithResolved(
    request: AiSdkModelTextRequest,
    resolved: ResolvedAiSdkModel,
    resolveModel: ResolveRunnerModel,
  ): AsyncGenerator<ModelStreamEvent> {
    const projectedRequest = projectRequestHistory(request, resolved);
    // Images 是一次性请求，连接或读取超时也不能触发 adapter 层重放。
    yield* runStreamText({
      debugDir: this.debugDir,
      env: this.env,
      logger: this.logger,
      request: getCurrentModelInvocationContext()?.imageGenerationPrompt
        ? { ...projectedRequest, modelRetryBudget: ModelRetryBudget.SingleAttempt }
        : projectedRequest,
      resolveModel,
      resolved,
      retry: this.retry,
      runtime: this.runtime,
      statusSink: this.statusSink,
      physicalRequestAccounting: this.physicalRequestAccounting,
      streamIdleTimeoutMs: this.streamIdleTimeoutMs,
      modelIoFullRetentionEnabled: this.modelIoFullRetentionEnabled,
    });
  }
}
