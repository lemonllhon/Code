import {
  ModelErrorCode,
  ModelFailureReason,
  ModelProtocolError,
  type ModelOptions,
  type ModelProperties,
  type ModelRequestAuth,
} from "@lcode/contracts";
import { isApiKeyAccess, type RegistryProviderConfig } from "@lcode/provider";
import type { ModelExecutionRequest } from "./model.js";
import { isGptImageModelId } from "@lcode/shared/model-config";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import type { AiSdkResolvedModel } from "./model-execution.js";
import type { AiSdkModelTextRequest, ResolvedAiSdkModel } from "./runner-runtime.js";
import { normalizeReasoningHistory } from "./reasoning-history-normalization.js";

export function boundModelProperties(
  properties: ModelProperties,
  access: RegistryProviderConfig["access"],
): ModelProperties {
  // agy 在 MCP 工具目录缩小后再次扩容时会重建 ACP 会话。按真实渠道绑定，
  // 不能用 providerId 匹配，否则同名的自定义 API 也会改变待办步骤的工具投影。
  return access.type === "oauth-account" &&
    normalizeProviderAuthChannelId(access.channelId) === "antigravity-cli"
    ? { ...properties, requiresStableToolCatalog: true }
    : properties;
}

export function assertTextModelEndpoint(
  model: Pick<AiSdkResolvedModel, "providerKind" | "providerId" | "modelId">,
): void {
  if (
    (model.providerKind === "openai" || model.providerKind === "openai-compatible") &&
    isGptImageModelId(model.modelId)
  ) {
    // Images 专用模型在文本接口可能被网关包装成 503，进入重试前按本地请求错误收口。
    throw new ModelProtocolError(
      ModelErrorCode.InvalidModelRequest,
      `${model.modelId} requires the Images API. Switch to a chat model that supports the image_generation tool to generate images in this conversation.`,
      {
        providerId: model.providerId,
        modelId: model.modelId,
        reason: ModelFailureReason.InvalidRequest,
        retryable: false,
        source: "runtime",
      },
    );
  }
}

// 专用 OAuth 图像模型仅在插件声明 Responses 转换能力时放行，和 Images 一样只传本轮提示。
export function projectStreamRequest(
  request: ModelExecutionRequest,
  model: Parameters<typeof assertTextModelEndpoint>[0],
  access: RegistryProviderConfig["access"],
  supportsResponsesImageGeneration?: boolean,
  prompt?: string,
): ModelExecutionRequest {
  if (
    prompt &&
    access.type === "oauth-account" &&
    model.providerKind === "openai" &&
    supportsResponsesImageGeneration &&
    isGptImageModelId(model.modelId)
  ) {
    return {
      messages: [{ role: "user", content: prompt }],
      options: request.options,
      abortSignal: request.abortSignal,
    };
  }
  if (!isApiKeyAccess(access) || !prompt) assertTextModelEndpoint(model);
  return request;
}

export function requireMaxOutputTokens(options: ModelOptions): number {
  if (options.maxOutputTokens === undefined) {
    throw new ModelProtocolError(
      ModelErrorCode.InvalidModelRequest,
      "maxOutputTokens requires an explicit request value",
    );
  }
  return options.maxOutputTokens;
}

export function hasRequestAuth(
  requestAuth: ModelRequestAuth | undefined,
): requestAuth is ModelRequestAuth {
  if (requestAuth?.apiKey?.trim()) return true;
  return Object.values(requestAuth?.headers ?? {}).some((value) => value.trim().length > 0);
}

export function assertSameBoundModel(
  bound: ResolvedAiSdkModel,
  refreshed: AiSdkResolvedModel,
): AiSdkResolvedModel {
  if (bound.providerId !== refreshed.providerId || bound.modelId !== refreshed.modelId) {
    throw new Error("Runtime header refresh changed the bound model identity.");
  }
  return refreshed;
}

export function projectRequestHistory(
  request: AiSdkModelTextRequest,
  resolved: ResolvedAiSdkModel,
): AiSdkModelTextRequest {
  // 跨供应商时，Anthropic signature、OpenAI item reference 等私有 reasoning 元数据
  // 都不能进入目标请求。统一在逻辑请求入口投影一次；后续物理 attempt 只复用副本，
  // 避免重复结构修复改变消息轮次。
  const messages = normalizeReasoningHistory(request.messages, {
    providerId: resolved.providerId,
    modelId: resolved.modelId,
  });
  return messages === request.messages ? request : { ...request, messages };
}
