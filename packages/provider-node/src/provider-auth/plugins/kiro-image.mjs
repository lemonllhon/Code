import jpeg from "jpeg-js";
import { PNG } from "pngjs";

/** 只提供固定 Kiro hook 使用的图片操作；纯 JS 可进入同一 Worker/SEA，不依赖 Bun 或原生动态库。 */
export class NodeKiroImage {
  constructor(raw, { maxPixels = 50_000_000 } = {}) {
    this.raw = raw;
    this.maxPixels = maxPixels;
  }
  async metadata() {
    if (this.meta) return this.meta;
    const b = this.raw;
    let width, height, format;
    if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      width = b.readUInt32BE(16);
      height = b.readUInt32BE(20);
      format = "png";
    } else if (b[0] === 255 && b[1] === 216) {
      for (let i = 2; i + 8 < b.length; ) {
        if (b[i++] !== 255) continue;
        const marker = b[i++];
        if (marker === 255 || marker === 0 || marker === 216) continue;
        const length = b.readUInt16BE(i);
        if ([192, 193, 194].includes(marker)) {
          height = b.readUInt16BE(i + 3);
          width = b.readUInt16BE(i + 5);
          format = "jpeg";
          break;
        }
        if (length < 2) break;
        i += length;
      }
    }
    if (!width || !height)
      throw Object.assign(new Error("Unsupported image"), { code: "ERR_IMAGE_FORMAT_UNSUPPORTED" });
    if (width * height > this.maxPixels)
      throw Object.assign(new Error("Image too large"), { code: "ERR_IMAGE_TOO_MANY_PIXELS" });
    this.meta = { width, height, format };
    return this.meta;
  }
  resize(width, height) {
    this.edge = Math.min(width, height);
    return this;
  }
  png() {
    return { toBase64: () => this.encode("png") };
  }
  jpeg({ quality = 80 } = {}) {
    return { toBase64: () => this.encode("jpeg", quality) };
  }
  webp() {
    throw Object.assign(new Error("Unsupported format"), { code: "ERR_IMAGE_FORMAT_UNSUPPORTED" });
  }
  async encode(format, quality) {
    const meta = await this.metadata();
    // 先验证像素上界再解码；PNG 用异步解压，JPEG 的内存和分辨率也受解码器限制。
    const input =
      meta.format === "png"
        ? await new Promise((resolve, reject) =>
            new PNG().parse(this.raw, (error, data) => (error ? reject(error) : resolve(data))),
          )
        : jpeg.decode(this.raw, {
            useTArray: true,
            maxResolutionInMP: this.maxPixels / 1_000_000,
            maxMemoryUsageInMB: 256,
          });
    const scale = Math.min(
      1,
      (this.edge ?? Math.max(meta.width, meta.height)) / Math.max(meta.width, meta.height),
    );
    const width = Math.max(1, Math.round(meta.width * scale)),
      height = Math.max(1, Math.round(meta.height * scale));
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const from =
          (Math.min(meta.height - 1, Math.floor(y / scale)) * meta.width +
            Math.min(meta.width - 1, Math.floor(x / scale))) *
          4;
        const to = (y * width + x) * 4;
        for (let c = 0; c < 4; c++) data[to + c] = input.data[from + c];
      }
    if (format === "jpeg")
      return Buffer.from(jpeg.encode({ width, height, data }, quality).data).toString("base64");
    return new Promise((resolve, reject) => {
      const png = new PNG({ width, height });
      png.data = data;
      const chunks = [];
      png
        .pack()
        .on("data", (chunk) => chunks.push(chunk))
        .on("end", () => resolve(Buffer.concat(chunks).toString("base64")))
        .on("error", reject);
    });
  }
}
