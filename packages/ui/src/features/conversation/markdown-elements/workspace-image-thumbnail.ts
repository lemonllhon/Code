import type { IFileService } from "@lcode/services";
import { inferImageMediaType } from "@/features/preview/model/codeViewer.js";
import { decodeBase64ToArrayBuffer } from "@/features/preview/model/officeFilePreview.js";

// APNG 在首个 IDAT 之前声明 acTL。仅静态 PNG 与 JPEG 可以安全派生单帧缩略图。
export function staticImageSize(bytes: Uint8Array, mediaType: string) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mediaType === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216) {
    for (let offset = 2; offset + 9 <= bytes.length && bytes[offset] === 255; ) {
      const marker = bytes[offset + 1]!;
      if (marker === 255) {
        offset++;
        continue;
      }
      if (marker === 0xda || marker === 0xd9) break;
      const length = view.getUint16(offset + 2);
      if (length < 2 || offset + 2 + length > bytes.length) break;
      if (marker >= 0xc0 && marker <= 0xc3 && length >= 8) {
        return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
      }
      offset += 2 + length;
    }
    return null;
  }
  if (
    mediaType !== "image/png" ||
    bytes.length < 33 ||
    view.getUint32(0) !== 0x89504e47 ||
    view.getUint32(4) !== 0x0d0a1a0a
  )
    return null;
  for (let offset = 8; offset <= bytes.length - 12; ) {
    const type = view.getUint32(offset + 4);
    if (type === 0x6163544c) return null;
    if (type === 0x49444154) return { width: view.getUint32(16), height: view.getUint32(20) };
    offset += 12 + view.getUint32(offset);
  }
  return null;
}

export async function readWorkspaceImage(service: IFileService, path: string) {
  if (service.readImagePreviewBytes) {
    try {
      const bytes = await service.readImagePreviewBytes({ path });
      return { bytes, mediaType: inferImageMediaType(path) ?? "application/octet-stream" };
    } catch (error) {
      // 旧 RPC proxy 对不存在的成员也返回 callable；仅缺少该方法时退回旧读取。
      if (
        !(
          error instanceof Error &&
          error.message.includes("Method not found: readImagePreviewBytes")
        )
      )
        throw error;
    }
  }
  const preview = await service.readMediaPreview({ path });
  return {
    bytes: new Uint8Array(decodeBase64ToArrayBuffer(preview.dataBase64)),
    mediaType: preview.mediaType,
  };
}

export async function prepareWorkspaceImage(
  { bytes, mediaType }: Awaited<ReturnType<typeof readWorkspaceImage>>,
  maxEdge: number,
) {
  const original = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mediaType });
  let thumbnail = original;
  const size = staticImageSize(bytes, mediaType);
  if (
    typeof createImageBitmap === "function" &&
    size &&
    Math.max(size.width, size.height) > maxEdge
  ) {
    let bitmap: ImageBitmap | undefined;
    try {
      // 原生解码直接产出缩略位图，避免先把整张截图展开成 RGBA 再缩小。
      bitmap = await createImageBitmap(
        original,
        size.width >= size.height
          ? { resizeWidth: maxEdge, resizeQuality: "high" }
          : { resizeHeight: maxEdge, resizeQuality: "high" },
      );
      const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (context) {
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        thumbnail = await new Promise<Blob>((resolve) =>
          canvas.toBlob((blob) => resolve(blob ?? original), mediaType, 0.92),
        );
        canvas.width = canvas.height = 0;
      }
    } catch {
      // 浏览器仍可能通过 img 解码该格式；保留透明度、动画和旧图库的既有回退。
    } finally {
      bitmap?.close();
    }
  }
  const src = URL.createObjectURL(original);
  const thumbnailSrc = original === thumbnail ? src : URL.createObjectURL(thumbnail);
  return {
    src,
    thumbnailSrc,
    dispose() {
      URL.revokeObjectURL(src);
      if (thumbnailSrc !== src) URL.revokeObjectURL(thumbnailSrc);
    },
  };
}
