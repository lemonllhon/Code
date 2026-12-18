import { createHash } from "node:crypto";
import {
  modelMessageContentToText,
  type ModelInputMessage,
  type ModelMessageContentBlock,
} from "../deps.js";

export const DEFAULT_ACTIVE_MEDIA_GROUP_WINDOW = 3;
export const DEFAULT_MAX_RETAINED_HISTORICAL_MEDIA_BLOCKS = 12;
export const DEFAULT_MAX_HISTORICAL_MEDIA_BYTES = 15 * 1024 * 1024;
/** 仅对 >= 1 KiB 的真实图片/媒体执行内容哈希去重，避免微小图标或短占位被反膨胀。 */
export const DEFAULT_MIN_DEDUP_IMAGE_BYTES = 1_024;

export interface SlidingWindowMediaBlockRef {
  blockIndex: number;
  contentHash?: string;
  groupId: number;
  messageIndex: number;
  protected: boolean;
  requestBytes: number;
}

export interface SlidingWindowMediaPlan {
  deduplicatedHashByKey: Map<string, string>;
  mediaBlocks: SlidingWindowMediaBlockRef[];
  protectedMedia: SlidingWindowMediaBlockRef[];
  protectedMediaBytes: number;
  retainedKeys: Set<string>;
  toolCallSourceById: Map<string, string>;
  totalHistoricalMediaBytes: number;
  totalMediaBytes: number;
}

export function computeMediaContentHash(block: ModelMessageContentBlock): string | undefined {
  let payload: string | undefined;
  if (block.type === "image" || block.type === "video") {
    payload = block.dataUrl;
  } else if (block.type === "file" && block.dataUrl && !block.text) {
    payload = block.dataUrl;
  }
  if (!payload) return undefined;
  return createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 12);
}

export function mediaRequestBytes(block: ModelMessageContentBlock): number {
  if (block.type === "image" || block.type === "video") {
    return Buffer.byteLength(block.dataUrl, "utf8");
  }
  if (block.type === "file" && block.dataUrl && !block.text) {
    return Buffer.byteLength(block.dataUrl, "utf8");
  }
  return 0;
}

export function mediaBlockKey(input: { blockIndex: number; messageIndex: number }): string {
  return `${input.messageIndex}:${input.blockIndex}`;
}

export function planSlidingWindowMediaRetention(
  messages: readonly ModelInputMessage[],
  options: {
    latestUserIndex: number;
    maxHistoricalMediaBytes: number;
    maxRecentMediaGroups: number;
    maxRetainedHistoricalMedia: number;
    minDedupImageBytes?: number;
  },
): SlidingWindowMediaPlan {
  const minDedupBytes = options.minDedupImageBytes ?? DEFAULT_MIN_DEDUP_IMAGE_BYTES;
  const toolCallSourceById = collectToolCallSources(messages);
  const mediaBlocks: SlidingWindowMediaBlockRef[] = [];
  let nextGroupId = 1;
  let activeAssistantToolGroupId: number | undefined;

  messages.forEach((message, messageIndex) => {
    if (message.role === "assistant") {
      activeAssistantToolGroupId =
        message.toolCalls && message.toolCalls.length > 0 ? nextGroupId++ : undefined;
      return;
    }
    if (message.role !== "tool") {
      activeAssistantToolGroupId = undefined;
    }
    if (!Array.isArray(message.content)) return;

    const isProtected = messageIndex === options.latestUserIndex;
    let messageGroupId: number | undefined;
    message.content.forEach((block, blockIndex) => {
      const requestBytes = mediaRequestBytes(block);
      if (requestBytes === 0) return;
      if (messageGroupId === undefined) {
        messageGroupId =
          message.role === "tool" && activeAssistantToolGroupId !== undefined
            ? activeAssistantToolGroupId
            : nextGroupId++;
      }
      mediaBlocks.push({
        blockIndex,
        ...(requestBytes >= minDedupBytes ? { contentHash: computeMediaContentHash(block) } : {}),
        groupId: messageGroupId,
        messageIndex,
        protected: isProtected,
        requestBytes,
      });
    });
  });

  const totalMediaBytes = mediaBlocks.reduce((sum, block) => sum + block.requestBytes, 0);
  const protectedMedia = mediaBlocks.filter((block) => block.protected);
  const protectedMediaBytes = protectedMedia.reduce((sum, block) => sum + block.requestBytes, 0);
  const totalHistoricalMediaBytes = totalMediaBytes - protectedMediaBytes;

  const retainedKeys = new Set<string>(protectedMedia.map(mediaBlockKey));
  const deduplicatedHashByKey = new Map<string, string>();
  const seenRetainedHashes = new Set<string>();
  for (const media of protectedMedia) {
    if (media.contentHash) seenRetainedHashes.add(media.contentHash);
  }
  const historicalNewestFirst = mediaBlocks
    .filter((block) => !block.protected)
    .sort(
      (left, right) => right.messageIndex - left.messageIndex || right.blockIndex - left.blockIndex,
    );

  // 按从新到旧统计含媒体的工具调用组/消息组排名，最近 maxRecentMediaGroups 组留在活跃视觉窗口内。
  const groupRankById = new Map<number, number>();
  for (const block of historicalNewestFirst) {
    if (!groupRankById.has(block.groupId)) {
      groupRankById.set(block.groupId, groupRankById.size);
    }
  }

  let remainingBytes = Math.max(0, options.maxHistoricalMediaBytes);
  let retainedHistoricalCount = 0;

  for (const media of historicalNewestFirst) {
    const groupRank = groupRankById.get(media.groupId) ?? Number.MAX_SAFE_INTEGER;
    if (groupRank >= options.maxRecentMediaGroups) continue;
    // 活跃视觉窗口内重复图片按 SHA-256 去重：保留较新一份，较早重复副本不挤占字节与张数配额。
    if (media.contentHash && seenRetainedHashes.has(media.contentHash)) {
      deduplicatedHashByKey.set(mediaBlockKey(media), media.contentHash);
      continue;
    }
    if (retainedHistoricalCount >= options.maxRetainedHistoricalMedia) continue;
    if (media.requestBytes > remainingBytes) continue;
    retainedKeys.add(mediaBlockKey(media));
    if (media.contentHash) seenRetainedHashes.add(media.contentHash);
    remainingBytes -= media.requestBytes;
    retainedHistoricalCount += 1;
  }

  return {
    deduplicatedHashByKey,
    mediaBlocks,
    protectedMedia,
    protectedMediaBytes,
    retainedKeys,
    toolCallSourceById,
    totalHistoricalMediaBytes,
    totalMediaBytes,
  };
}

export function formatDuplicateMediaDedupBlock(
  block: ModelMessageContentBlock,
  message: ModelInputMessage,
  toolCallSourceById: ReadonlyMap<string, string>,
  contentHash: string,
): ModelMessageContentBlock {
  const mediaType = resolveBlockMediaType(block);
  const source = resolveBlockSourceReference(block, message, toolCallSourceById);
  return {
    type: "text",
    text: `[Duplicate media deduplicated (sha256=${contentHash}, mediaType=${mediaType}, source=${source}); identical media already retained in a newer turn of the active visual window]`,
  };
}

export function formatHistoricalMediaOffloadBlock(
  block: ModelMessageContentBlock,
  message: ModelInputMessage,
  toolCallSourceById: ReadonlyMap<string, string>,
): ModelMessageContentBlock {
  const mediaType = resolveBlockMediaType(block);
  const source = resolveBlockSourceReference(block, message, toolCallSourceById);
  return {
    type: "text",
    text: `[Historical media offloaded (mediaType=${mediaType}, source=${source}); call Read on source if visual re-inspection is required]`,
  };
}

function resolveBlockMediaType(block: ModelMessageContentBlock): string {
  if (block.type === "image" || block.type === "video" || block.type === "file") {
    return block.mediaType || "application/octet-stream";
  }
  return "application/octet-stream";
}

function resolveBlockSourceReference(
  block: ModelMessageContentBlock,
  message: ModelInputMessage,
  toolCallSourceById: ReadonlyMap<string, string>,
): string {
  if (block.type === "image" || block.type === "video" || block.type === "file") {
    const directPath = block.source?.path?.trim();
    if (directPath) return directPath;
    const directUri = block.source?.uri?.trim();
    if (directUri) return directUri;
  }
  if (message.toolCallId) {
    const pairedPath = toolCallSourceById.get(message.toolCallId);
    if (pairedPath) return pairedPath;
  }
  if (Array.isArray(message.content)) {
    for (const sibling of message.content) {
      if (sibling.type !== "text") continue;
      const match = /\[(?:Image|Video|PDF): source: ([^\]]+)\]/u.exec(sibling.text);
      if (match?.[1]?.trim()) return match[1].trim();
    }
  }
  if (block.type === "image" || block.type === "video" || block.type === "file") {
    const fallback = block.source?.placeholder?.trim() || block.source?.id?.trim();
    if (fallback && fallback !== "Read image" && fallback !== "Read video") {
      return fallback;
    }
  }
  const rendered = modelMessageContentToText([block]).trim();
  return rendered.length > 0 && !rendered.startsWith("[") ? rendered : "inline-media";
}

function collectToolCallSources(messages: readonly ModelInputMessage[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant" || !message.toolCalls) continue;
    for (const call of message.toolCalls) {
      if (!call.id || typeof call.input !== "object" || call.input === null) continue;
      const record = call.input as Record<string, unknown>;
      const candidate =
        stringField(record.file_path) ??
        stringField(record.path) ??
        stringField(record.notebook_path) ??
        stringField(record.url) ??
        stringField(record.uri);
      if (candidate) {
        map.set(call.id, candidate);
      }
    }
  }
  return map;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
