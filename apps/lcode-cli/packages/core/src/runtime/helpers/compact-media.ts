import { traceContextToLogContext } from "../deps.js";
import type {
  Logger,
  ModelInputMessage,
  ModelMessageContent,
  ModelMessageContentBlock,
  TraceContext,
} from "../deps.js";
import {
  officialCuaImageRefIndexesForUnavailableMedia,
  officialCuaRasterUnavailableBlock,
} from "./official-cua-media.js";

interface CompactMediaPlaceholderProjection {
  messages: ModelInputMessage[];
  replacedMediaCount: number;
}

export function countCompactMediaBlocks(messages: readonly ModelInputMessage[]): number {
  let count = 0;
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (isCompactMediaBlock(block)) count += 1;
    }
  }
  return count;
}

export function projectCompactMediaForRetry(
  messages: readonly ModelInputMessage[],
): CompactMediaPlaceholderProjection {
  let replacedMediaCount = 0;
  const projectedMessages = messages.map((message) => {
    const projectedContent = projectCompactContent(message.content);
    replacedMediaCount += projectedContent.replacedMediaCount;
    if (projectedContent.replacedMediaCount === 0) return message;

    return {
      ...message,
      cacheControl: message.cacheControl ? { ...message.cacheControl } : undefined,
      content: projectedContent.content,
      toolCalls: message.toolCalls?.map((toolCall) => ({ ...toolCall })),
    };
  });

  return {
    messages: projectedMessages,
    replacedMediaCount,
  };
}

export function logCompactMediaRetryProjection(
  logger: Logger | undefined,
  traceContext: TraceContext,
  projection: CompactMediaPlaceholderProjection,
): void {
  if (projection.replacedMediaCount === 0) return;
  logger?.debug("Compact request media replaced with placeholders", {
    ...traceContextToLogContext(traceContext),
    event: "compact.request.media_placeholder_projection",
    module: "core.runtime",
    replacedMediaCount: projection.replacedMediaCount,
    status: "completed",
  });
}

function projectCompactContent(content: ModelMessageContent): {
  content: ModelMessageContent;
  replacedMediaCount: number;
} {
  if (!Array.isArray(content)) {
    return { content, replacedMediaCount: 0 };
  }

  const replacedIndexes = new Set<number>();
  const projectedBlocks = content.map((block, blockIndex) => {
    const projectedBlock = projectCompactBlock(block);
    if (projectedBlock.replaced) replacedIndexes.add(blockIndex);
    return projectedBlock.block;
  });

  const imageRefIndexes = officialCuaImageRefIndexesForUnavailableMedia(content, replacedIndexes);
  for (const imageRefIndex of imageRefIndexes) {
    projectedBlocks[imageRefIndex - 1] = officialCuaRasterUnavailableBlock();
    projectedBlocks[imageRefIndex] = { type: "text", text: "" };
  }

  return {
    content: replacedIndexes.size > 0 ? projectedBlocks : content,
    replacedMediaCount: replacedIndexes.size,
  };
}

function projectCompactBlock(block: ModelMessageContentBlock): {
  block: ModelMessageContentBlock;
  replaced: boolean;
} {
  if (block.type === "image") {
    return {
      block: compactPlaceholderBlock("image", extractCompactMediaSourceHint(block)),
      replaced: true,
    };
  }
  // video 与 image/document 同语义：retry 媒体瘦身漏掉 video 会让大体积 base64
  // 原样穿过 retry 请求，违背占位投影的目的。
  if (block.type === "video") {
    return {
      block: compactPlaceholderBlock("video", extractCompactMediaSourceHint(block)),
      replaced: true,
    };
  }
  if (block.type === "file" && isCompactDocumentMedia(block)) {
    return {
      block: compactPlaceholderBlock("document", extractCompactMediaSourceHint(block)),
      replaced: true,
    };
  }
  return { block: cloneCompactBlock(block), replaced: false };
}

function isCompactMediaBlock(block: ModelMessageContentBlock): boolean {
  return (
    block.type === "image" ||
    block.type === "video" ||
    (block.type === "file" && isCompactDocumentMedia(block))
  );
}

function extractCompactMediaSourceHint(
  block: Extract<ModelMessageContentBlock, { type: "image" | "video" | "file" }>,
): string | undefined {
  const path = block.source?.path?.trim();
  if (path) return path;
  if (block.type === "file") {
    const name = block.name?.trim();
    if (name) return name;
  }
  const placeholder = block.source?.placeholder?.trim();
  if (placeholder && placeholder !== "Read image" && placeholder !== "Read video") {
    return placeholder;
  }
  return undefined;
}

function isCompactDocumentMedia(
  block: Extract<ModelMessageContentBlock, { type: "file" }>,
): boolean {
  if (block.text !== undefined && block.text.length > 0) return false;
  return Boolean(block.dataUrl || block.uri);
}

function compactPlaceholderBlock(
  kind: "document" | "image" | "video",
  sourceHint?: string,
): ModelMessageContentBlock {
  // 无来源提示时保持原有短占位文案，有路径/文件名时附带来源以便摘要保留可回查线索。
  return { type: "text", text: sourceHint ? `[${kind}: ${sourceHint}]` : `[${kind}]` };
}

function cloneCompactBlock(block: ModelMessageContentBlock): ModelMessageContentBlock {
  if ("source" in block && block.source) {
    return { ...block, source: { ...block.source } };
  }
  return { ...block };
}
