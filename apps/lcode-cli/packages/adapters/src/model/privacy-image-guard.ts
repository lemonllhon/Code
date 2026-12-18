export const MAX_IMAGE_PIXELS = 64_000_000;
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

export type DetectedImageFormat = "png" | "jpeg" | "gif" | "webp";

export interface ValidatedImageInfo {
  ok: true;
  format: DetectedImageFormat;
  width: number;
  height: number;
}

export interface RejectedImageInfo {
  ok: false;
  reason: string;
}

const DATA_URL_RE = /^data:([^;,]+);base64,([\s\S]+)$/iu;

export function parseImageDataUrl(
  dataUrl: string,
): { mediaType: string; bytes: Buffer } | undefined {
  const match = DATA_URL_RE.exec(dataUrl.trim());
  if (!match) return undefined;
  const mediaType = match[1]!.trim().toLowerCase();
  const payload = match[2]!.replace(/\s+/gu, "");
  if (!payload || !/^[A-Za-z0-9+/=_-]+$/u.test(payload)) return undefined;
  const normalized = payload.replace(/-/gu, "+").replace(/_/gu, "/");
  const bytes = Buffer.from(normalized, "base64");
  if (bytes.byteLength === 0) return undefined;
  return { mediaType, bytes };
}

export function detectImageFormat(bytes: Uint8Array): DetectedImageFormat | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  return undefined;
}

function readU16BE(b: Uint8Array, i: number): number {
  return ((b[i]! << 8) | b[i + 1]!) >>> 0;
}

function readU16LE(b: Uint8Array, i: number): number {
  return (b[i]! | (b[i + 1]! << 8)) >>> 0;
}

function readU32BE(b: Uint8Array, i: number): number {
  return ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
}

function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return undefined;
    const marker = bytes[offset++]!;
    if (marker === 0xd9 || marker === 0xda) return undefined;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > bytes.length) return undefined;
    const segLen = readU16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.length) return undefined;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (segLen < 7) return undefined;
      return { height: readU16BE(bytes, offset + 3), width: readU16BE(bytes, offset + 5) };
    }
    offset += segLen;
  }
  return undefined;
}

function readWebpDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 30) return undefined;
  const tag = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (tag === "VP8X") {
    const w = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const h = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return { width: w, height: h };
  }
  if (tag === "VP8L" && bytes[20] === 0x2f) {
    const bits =
      (bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (tag === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { width: readU16LE(bytes, 26) & 0x3fff, height: readU16LE(bytes, 28) & 0x3fff };
  }
  return undefined;
}

export function readImageDimensions(
  bytes: Uint8Array,
  format: DetectedImageFormat,
): { width: number; height: number } | undefined {
  if (format === "png") {
    if (
      bytes.length < 24 ||
      bytes[12] !== 0x49 ||
      bytes[13] !== 0x48 ||
      bytes[14] !== 0x44 ||
      bytes[15] !== 0x52
    ) {
      return undefined;
    }
    return { width: readU32BE(bytes, 16), height: readU32BE(bytes, 20) };
  }
  if (format === "gif") {
    if (bytes.length < 10) return undefined;
    return { width: readU16LE(bytes, 6), height: readU16LE(bytes, 8) };
  }
  if (format === "jpeg") return readJpegDimensions(bytes);
  return readWebpDimensions(bytes);
}

/**
 * 解码 LZW 前预扫描 GIF 块结构统计帧数：
 * 0 = 结构损坏，1 = 静态单帧，2 = 多帧动画（立即停止，防止小体积 GIF 解压炸弹或漏扫后续帧）。
 */
export function countGifFrames(bytes: Uint8Array): number {
  if (bytes.length < 13) return 0;
  let i = 13;
  if ((bytes[10]! & 0x80) !== 0) {
    i += 3 << ((bytes[10]! & 0x07) + 1);
  }
  const skipSubBlocks = (): boolean => {
    while (i < bytes.length) {
      const len = bytes[i]!;
      i += 1 + len;
      if (len === 0) return i <= bytes.length;
    }
    return false;
  };
  let frames = 0;
  while (i < bytes.length) {
    const intro = bytes[i]!;
    if (intro === 0x21) {
      i += 2;
      if (!skipSubBlocks()) return 0;
    } else if (intro === 0x2c) {
      if (++frames > 1) return 2;
      if (i + 10 > bytes.length) return 0;
      const flags = bytes[i + 9]!;
      if ((flags & 0x80) !== 0) {
        i += 3 << ((flags & 0x07) + 1);
      }
      i += 11;
      if (!skipSubBlocks()) return 0;
    } else if (intro === 0x3b) {
      return frames;
    } else {
      return 0;
    }
  }
  return frames;
}

export function validateImageBytes(bytes: Uint8Array): ValidatedImageInfo | RejectedImageInfo {
  if (bytes.byteLength === 0) return { ok: false, reason: "Image payload is empty" };
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    return { ok: false, reason: `Image exceeds ${MAX_IMAGE_BYTES} byte limit` };
  }
  const format = detectImageFormat(bytes);
  if (!format) {
    return { ok: false, reason: "Unsupported or unrecognized image format" };
  }
  const dims = readImageDimensions(bytes, format);
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    return { ok: false, reason: `Invalid ${format} image header dimensions` };
  }
  if (dims.width * dims.height > MAX_IMAGE_PIXELS) {
    return {
      ok: false,
      reason: `Image dimensions ${dims.width}x${dims.height} exceed 64MP safety limit`,
    };
  }
  if (format === "gif") {
    const frames = countGifFrames(bytes);
    if (frames === 0) return { ok: false, reason: "Corrupted GIF block structure" };
    if (frames > 1) return { ok: false, reason: "Animated multi-frame GIF cannot be redacted" };
  }
  return { ok: true, format, width: dims.width, height: dims.height };
}

export class AsyncSemaphore {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly limit: number) {}
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (this.active >= this.limit) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.queue.indexOf(wake);
          if (idx >= 0) this.queue.splice(idx, 1);
          reject(signal?.reason ?? new Error("Aborted"));
        };
        const wake = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.queue.push(wake);
      });
    }
    this.active++;
    try {
      signal?.throwIfAborted();
      return await task();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export class BoundedLruCache<K, V> {
  private map = new Map<K, V>();
  constructor(private readonly maxEntries: number) {}
  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined;
    const val = this.map.get(key)!;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }
  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
  clear(): void {
    this.map.clear();
  }
}
