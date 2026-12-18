import {
  CoreErrorType,
  MEDIA_BUDGET_CURRENT_ATTACHMENT_TOO_LARGE_ERROR_CODE,
  createCoreError,
  traceContextToLogContext,
} from "../deps.js";
import type {
  Logger,
  ModelInputFormat,
  ModelInputMessage,
  ModelMessageContent,
  ModelMessageContentBlock,
  TraceContext,
} from "../deps.js";
import {
  officialCuaImageRefIndexesForUnavailableMedia,
  officialCuaRasterUnavailableBlock,
} from "./official-cua-media.js";
import { findLatestRealUserMessageIndex } from "./conversation.js";
import {
  projectMessagesForInputFormat,
  type MediaCapabilityProjection,
} from "./media-capability.js";
import {
  DEFAULT_ACTIVE_MEDIA_GROUP_WINDOW,
  DEFAULT_MAX_HISTORICAL_MEDIA_BYTES,
  DEFAULT_MAX_RETAINED_HISTORICAL_MEDIA_BLOCKS,
  formatDuplicateMediaDedupBlock,
  formatHistoricalMediaOffloadBlock,
  mediaBlockKey,
  mediaRequestBytes,
  planSlidingWindowMediaRetention,
} from "./media-sliding-window.js";

// 独立的视频预算无法约束请求总量；所有媒体统一按编码后的体积计入 40MiB，
// 为正文等非媒体内容预留空间。单文件原始字节限制由附件输入/Read 层负责。
const DEFAULT_MODEL_REQUEST_MEDIA_BUDGET_BYTES = 40 * 1024 * 1024;

export interface MediaBudgetProjection {
  messages: ModelInputMessage[];
  omittedMediaCount: number;
  projectedMediaBytes: number;
  retainedMediaCount: number;
  totalMediaBytes: number;
}

interface ModelMediaPolicyProjection {
  capabilityProjection: MediaCapabilityProjection;
  mediaBudgetProjection: MediaBudgetProjection;
  messages: ModelInputMessage[];
}

export function projectMessagesForModelMediaPolicy(
  messages: ModelInputMessage[],
  inputFormat: ModelInputFormat,
  options: {
    allowProtectedMediaOverflow?: boolean;
    latestRealUserMessageIndex?: number;
    maxRecentMediaGroups?: number;
    maxRetainedHistoricalMedia?: number;
    preserveLatestUserMedia?: boolean;
  } = {},
): ModelMediaPolicyProjection {
  // 直接调用 Model 的辅助链路曾只补 capability、漏掉聚合预算；两阶段必须
  // 在同一个请求策略边界串联，避免新增消费者继续手工拼装而遗漏其中一半。
  const capabilityProjection = projectMessagesForInputFormat(messages, inputFormat);
  const mediaBudgetProjection = projectMessagesForMediaBudget(capabilityProjection.messages, {
    allowProtectedMediaOverflow: options.allowProtectedMediaOverflow,
    latestRealUserMessageIndex: options.latestRealUserMessageIndex,
    maxRecentMediaGroups: options.maxRecentMediaGroups,
    maxRetainedHistoricalMedia: options.maxRetainedHistoricalMedia,
    preserveLatestUserMedia: options.preserveLatestUserMedia,
  });
  return {
    capabilityProjection,
    mediaBudgetProjection,
    messages: mediaBudgetProjection.messages,
  };
}

export interface MediaBudgetProjectionOptions {
  allowProtectedMediaOverflow?: boolean;
  latestRealUserMessageIndex?: number;
  maxHistoricalMediaBytes?: number;
  maxMediaBytes?: number;
  maxRecentMediaGroups?: number;
  maxRetainedHistoricalMedia?: number;
  preserveLatestUserMedia?: boolean;
}

export function projectMessagesForMediaBudget(
  messages: ModelInputMessage[],
  options: MediaBudgetProjectionOptions = {},
): MediaBudgetProjection {
  const maxMediaBytes = options.maxMediaBytes ?? DEFAULT_MODEL_REQUEST_MEDIA_BUDGET_BYTES;
  if (!Number.isFinite(maxMediaBytes) || maxMediaBytes < 0) {
    throw createCoreError(CoreErrorType.ConfigurationError, "Invalid model request media budget", {
      context: { maxMediaBytes },
      recoverable: true,
    });
  }
  const latestUserIndex =
    options.preserveLatestUserMedia === false
      ? -1
      : resolveLatestRealUserMessageIndex(messages, options.latestRealUserMessageIndex);
  const explicitTotalCap = options.maxMediaBytes !== undefined;
  const preliminaryPlan = planSlidingWindowMediaRetention(messages, {
    latestUserIndex,
    maxHistoricalMediaBytes: maxMediaBytes,
    maxRecentMediaGroups: options.maxRecentMediaGroups ?? DEFAULT_ACTIVE_MEDIA_GROUP_WINDOW,
    maxRetainedHistoricalMedia:
      options.maxRetainedHistoricalMedia ?? DEFAULT_MAX_RETAINED_HISTORICAL_MEDIA_BLOCKS,
  });

  if (
    options.allowProtectedMediaOverflow !== true &&
    preliminaryPlan.protectedMediaBytes > maxMediaBytes
  ) {
    const errorCode = MEDIA_BUDGET_CURRENT_ATTACHMENT_TOO_LARGE_ERROR_CODE;
    const error = createCoreError(
      CoreErrorType.InvalidInput,
      "Current attachments are too large to send. Remove or compress attachments and try again.",
      {
        context: {
          code: errorCode,
          maxMediaBytes,
          protectedMediaBytes: preliminaryPlan.protectedMediaBytes,
          totalMediaBytes: preliminaryPlan.totalMediaBytes,
        },
        recoverable: true,
      },
    );
    // 跨进程只传通用 INVALID_INPUT 会丢失本地化语义；请求总量错误
    // 必须使用统一附件码，避免把 PDF 或混合附件误报成图片/视频错误。
    error.code = errorCode;
    throw error;
  }

  const remainingTotalBytes = Math.max(0, maxMediaBytes - preliminaryPlan.protectedMediaBytes);
  const effectiveHistoricalBytes = Math.min(
    remainingTotalBytes,
    options.maxHistoricalMediaBytes ??
      (explicitTotalCap ? remainingTotalBytes : DEFAULT_MAX_HISTORICAL_MEDIA_BYTES),
  );
  const plan =
    effectiveHistoricalBytes === maxMediaBytes
      ? preliminaryPlan
      : planSlidingWindowMediaRetention(messages, {
          latestUserIndex,
          maxHistoricalMediaBytes: effectiveHistoricalBytes,
          maxRecentMediaGroups: options.maxRecentMediaGroups ?? DEFAULT_ACTIVE_MEDIA_GROUP_WINDOW,
          maxRetainedHistoricalMedia:
            options.maxRetainedHistoricalMedia ?? DEFAULT_MAX_RETAINED_HISTORICAL_MEDIA_BLOCKS,
        });

  const omittedMediaCount = plan.mediaBlocks.length - plan.retainedKeys.size;
  if (omittedMediaCount === 0) {
    return {
      messages,
      omittedMediaCount: 0,
      projectedMediaBytes: plan.totalMediaBytes,
      retainedMediaCount: plan.mediaBlocks.length,
      totalMediaBytes: plan.totalMediaBytes,
    };
  }

  const messagesWithBudget = messages.map((message, messageIndex) => ({
    ...message,
    content: projectContent(
      message,
      messageIndex,
      plan.retainedKeys,
      plan.toolCallSourceById,
      plan.deduplicatedHashByKey,
    ),
    toolCalls: message.toolCalls?.map((toolCall) => ({ ...toolCall })),
    cacheControl: message.cacheControl ? { ...message.cacheControl } : undefined,
  }));
  const retainedMediaCount = plan.retainedKeys.size;

  return {
    messages: messagesWithBudget,
    omittedMediaCount,
    projectedMediaBytes: plan.mediaBlocks
      .filter((block) => plan.retainedKeys.has(mediaBlockKey(block)))
      .reduce((total, block) => total + block.requestBytes, 0),
    retainedMediaCount,
    totalMediaBytes: plan.totalMediaBytes,
  };
}

function resolveLatestRealUserMessageIndex(
  messages: ModelInputMessage[],
  latestRealUserMessageIndex: number | undefined,
): number {
  // cacheControl 现在是 provider cache marker，latest real user 身份由
  // provider projection 传入的 request-local index 承接；-1 明确表示没有真实用户，缺失时才回退到文本启发式。
  if (
    latestRealUserMessageIndex !== undefined &&
    Number.isInteger(latestRealUserMessageIndex) &&
    latestRealUserMessageIndex >= -1 &&
    latestRealUserMessageIndex < messages.length
  ) {
    return latestRealUserMessageIndex;
  }
  return findLatestRealUserMessageIndex(messages);
}

export function logMediaBudgetProjection(
  logger: Logger | undefined,
  traceContext: TraceContext,
  projection: MediaBudgetProjection,
  options: { event: string; message: string },
): void {
  if (projection.omittedMediaCount === 0) return;
  logger?.debug(options.message, {
    ...traceContextToLogContext(traceContext),
    event: options.event,
    module: "core.runtime",
    status: "completed",
    omittedMediaCount: projection.omittedMediaCount,
    projectedMediaBytes: projection.projectedMediaBytes,
    retainedMediaCount: projection.retainedMediaCount,
    totalMediaBytes: projection.totalMediaBytes,
  });
}

function projectContent(
  message: ModelInputMessage,
  messageIndex: number,
  retainedKeys: Set<string>,
  toolCallSourceById: ReadonlyMap<string, string>,
  deduplicatedHashByKey: ReadonlyMap<string, string>,
): ModelMessageContent {
  const content = message.content;
  if (!Array.isArray(content)) return content;

  const omittedBlockIndexes = new Set<number>();
  content.forEach((block, blockIndex) => {
    if (mediaRequestBytes(block) === 0) return;
    if (!retainedKeys.has(mediaBlockKey({ blockIndex, messageIndex }))) {
      omittedBlockIndexes.add(blockIndex);
    }
  });

  const pairedTextIndexes = officialCuaImageRefIndexesForUnavailableMedia(
    content,
    omittedBlockIndexes,
  );

  return content.map((block, blockIndex) => {
    if (pairedTextIndexes.has(blockIndex)) {
      return { type: "text", text: "" };
    }
    if (mediaRequestBytes(block) === 0) return cloneContentBlock(block);
    const key = mediaBlockKey({ blockIndex, messageIndex });
    if (retainedKeys.has(key)) return cloneContentBlock(block);
    const duplicateHash = deduplicatedHashByKey.get(key);
    return pairedTextIndexes.has(blockIndex + 1)
      ? officialCuaRasterUnavailableBlock()
      : duplicateHash
        ? formatDuplicateMediaDedupBlock(block, message, toolCallSourceById, duplicateHash)
        : formatHistoricalMediaOffloadBlock(block, message, toolCallSourceById);
  });
}

function cloneContentBlock(block: ModelMessageContentBlock): ModelMessageContentBlock {
  switch (block.type) {
    case "image":
    case "video":
    case "file":
      return { ...block, source: block.source ? { ...block.source } : undefined };
    case "text":
    case "reasoning":
    case "resource_link":
      return { ...block };
  }
}
