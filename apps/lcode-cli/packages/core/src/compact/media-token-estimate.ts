import type { ModelMessageContent, ModelMessageContentBlock } from "@lcode/contracts";

export const DEFAULT_IMAGE_MIN_TOKENS = 1_200;
export const DEFAULT_IMAGE_MAX_TOKENS = 4_096;
const IMAGE_BASE_RAW_BYTES = 64 * 1024;
const IMAGE_TOKENS_PER_EXTRA_64KIB = 256;

const DEFAULT_VIDEO_MIN_TOKENS = 4_096;
const DEFAULT_VIDEO_MAX_TOKENS = 32_768;
const VIDEO_TOKENS_PER_256KIB = 1_024;

const DEFAULT_DOCUMENT_MIN_TOKENS = 1_500;
const DEFAULT_DOCUMENT_MAX_TOKENS = 32_768;
const DOCUMENT_TOKENS_PER_4KIB = 64;

/**
 * 原因：estimateMessageTokens 此前将 image/video/二进制 file 全部转成 "[Attached image/png]"
 * 等短占位串，导致每张高分辨率图片只按 ~5 tokens 估算，进而令 55% 压缩保留尾上限、
 * 压缩后 truePostCompactTokenCount 与超窗裁组对图片负载失明。
 * 修复依据：按解码后的媒体字节数提供保守、供应商无关的视觉/文档 token 估算；
 * 已卸载为文本占位的媒体块属于 text 块，不在此重复计费。
 */
export function estimateMediaBlockTokens(block: ModelMessageContentBlock): number {
  if (block.type === "image") {
    const rawBytes = estimateDecodedMediaBytes(block.dataUrl, block.source?.sizeBytes);
    const extraChunks =
      rawBytes > IMAGE_BASE_RAW_BYTES
        ? Math.floor((rawBytes - IMAGE_BASE_RAW_BYTES) / IMAGE_BASE_RAW_BYTES)
        : 0;
    return Math.min(
      DEFAULT_IMAGE_MAX_TOKENS,
      DEFAULT_IMAGE_MIN_TOKENS + extraChunks * IMAGE_TOKENS_PER_EXTRA_64KIB,
    );
  }
  if (block.type === "video") {
    const rawBytes = estimateDecodedMediaBytes(block.dataUrl, block.source?.sizeBytes);
    const extraChunks = Math.floor(rawBytes / (256 * 1024));
    return Math.min(
      DEFAULT_VIDEO_MAX_TOKENS,
      DEFAULT_VIDEO_MIN_TOKENS + extraChunks * VIDEO_TOKENS_PER_256KIB,
    );
  }
  if (block.type === "file") {
    if (block.text !== undefined && block.text.length > 0) return 0;
    if (!block.dataUrl && !block.uri) return 0;
    const rawBytes = estimateDecodedMediaBytes(block.dataUrl, block.source?.sizeBytes);
    const extraTokens = Math.floor(rawBytes / 4_096) * DOCUMENT_TOKENS_PER_4KIB;
    return Math.min(DEFAULT_DOCUMENT_MAX_TOKENS, DEFAULT_DOCUMENT_MIN_TOKENS + extraTokens);
  }
  return 0;
}

export function estimateMessageMediaTokens(content: ModelMessageContent): number {
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const block of content) {
    total += estimateMediaBlockTokens(block);
  }
  return total;
}

export function hasProviderVisibleMediaBlock(content: ModelMessageContent): boolean {
  if (!Array.isArray(content)) return false;
  return content.some((block) => estimateMediaBlockTokens(block) > 0);
}

function estimateDecodedMediaBytes(
  dataUrl: string | undefined,
  declaredSizeBytes: number | undefined,
): number {
  if (
    typeof declaredSizeBytes === "number" &&
    Number.isFinite(declaredSizeBytes) &&
    declaredSizeBytes > 0
  ) {
    return Math.floor(declaredSizeBytes);
  }
  if (!dataUrl) return 0;
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex < 0) return dataUrl.length;
  const header = dataUrl.slice(0, commaIndex).toLowerCase();
  const payloadLength = Math.max(0, dataUrl.length - commaIndex - 1);
  return header.includes(";base64") ? Math.floor((payloadLength * 3) / 4) : payloadLength;
}
