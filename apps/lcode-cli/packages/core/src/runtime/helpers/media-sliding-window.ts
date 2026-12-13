import {
  modelMessageContentToText,
  type ModelInputMessage,
  type ModelMessageContentBlock,
} from "../deps.js";

export const DEFAULT_ACTIVE_MEDIA_GROUP_WINDOW = 3;
export const DEFAULT_MAX_RETAINED_HISTORICAL_MEDIA_BLOCKS = 12;
export const DEFAULT_MAX_HISTORICAL_MEDIA_BYTES = 15 * 1024 * 1024;

export interface SlidingWindowMediaBlockRef {
  blockIndex: number;
  groupId: number;
  messageIndex: number;
  protected: boolean;
  requestBytes: number;
}

export interface SlidingWindowMediaPlan {
  mediaBlocks: SlidingWindowMediaBlockRef[];
  protectedMedia: SlidingWindowMediaBlockRef[];
  protectedMediaBytes: number;
  retainedKeys: Set<string>;
  toolCallSourceById: Map<string, string>;
  totalHistoricalMediaBytes: number;
  totalMediaBytes: number;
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
  },
): SlidingWindowMediaPlan {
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
    if (retainedHistoricalCount >= options.maxRetainedHistoricalMedia) continue;
    if (media.requestBytes > remainingBytes) continue;
    retainedKeys.add(mediaBlockKey(media));
    remainingBytes -= media.requestBytes;
    retainedHistoricalCount += 1;
  }

  return {
    mediaBlocks,
    protectedMedia,
    protectedMediaBytes,
    retainedKeys,
    toolCallSourceById,
    totalHistoricalMediaBytes,
    totalMediaBytes,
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
