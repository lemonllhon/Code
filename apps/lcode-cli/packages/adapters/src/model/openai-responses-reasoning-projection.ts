export interface OpenAiResponsesReasoningProjectionOptions {
  apiFormat?: string;
  providerKind?: "openai" | "anthropic" | "openai-compatible" | "gateway" | "custom";
  providerOptions?: Record<string, unknown>;
}

export interface OpenAiResponsesReasoningPolicy {
  readonly isOpenAiResponses: boolean;
  readonly statelessStoredItemStrip: boolean;
  readonly storeDisabled: boolean;
}

export function resolveOpenAiResponsesReasoningPolicy(
  options: OpenAiResponsesReasoningProjectionOptions,
): OpenAiResponsesReasoningPolicy {
  const apiFormat =
    typeof options.apiFormat === "string"
      ? options.apiFormat
      : typeof options.providerOptions?.apiFormat === "string"
        ? options.providerOptions.apiFormat
        : undefined;
  const isOpenAiResponses = options.providerKind === "openai" && apiFormat === "openai-responses";
  if (!isOpenAiResponses) {
    return {
      isOpenAiResponses: false,
      statelessStoredItemStrip: false,
      storeDisabled: false,
    };
  }
  const openaiOptions = objectRecord(options.providerOptions?.openai);
  const storeDisabled = openaiOptions.store === false;
  const hasServerConversationState =
    typeof openaiOptions.previousResponseId === "string" ||
    typeof openaiOptions.conversation === "string";
  return {
    isOpenAiResponses: true,
    statelessStoredItemStrip: !storeDisabled && !hasServerConversationState,
    storeDisabled,
  };
}

export function shouldSkipReasoningBlockForOpenAiResponses(
  blockProviderOptions: unknown,
  policy: OpenAiResponsesReasoningPolicy,
): boolean {
  if (!policy.isOpenAiResponses) return false;
  const root = objectRecord(blockProviderOptions);
  const openai = objectRecord(root.openai);
  const azure = objectRecord(root.azure);
  const hasItemId = hasNonEmptyString(openai.itemId) || hasNonEmptyString(azure.itemId);
  const hasEncryptedContent =
    hasNonEmptyString(openai.reasoningEncryptedContent) ||
    hasNonEmptyString(azure.reasoningEncryptedContent);

  if (policy.statelessStoredItemStrip && hasItemId) {
    // 部分 Responses 兼容端点不支持无 previousResponseId 时回放 store=true 的
    // reasoning item_reference；只在 Responses 无状态回放边界丢弃该引用，避免工具结果续轮变成 5xx。
    return true;
  }

  if (!hasItemId && !hasEncryptedContent) {
    // 原因：@ai-sdk/openai 的 Responses 转换器会无条件丢弃无 itemId/encrypted_content 的跨模型推理块，
    // 并对每条历史推理块执行 JSON.stringify 产出 "Non-OpenAI reasoning parts are not supported" 告警。
    // 修复依据：规范历史仍保留原推理块，仅在 OpenAI Responses 出站投影边界跳过不可序列化推理块。
    return true;
  }

  if (policy.storeDisabled && !hasEncryptedContent) {
    // 原因：store=false 时缺少 encrypted_content 的推理块同样会被 @ai-sdk/openai 过滤并触发 SDK 告警。
    return true;
  }

  return false;
}

function hasNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
