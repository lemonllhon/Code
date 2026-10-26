import type { WallpaperAppearance } from "./wallpaperAppearance.js";

export const WALLPAPER_SOURCES = ["none", "baili", "aemeath", "custom"] as const;
export type WallpaperSource = (typeof WALLPAPER_SOURCES)[number];
export interface WallpaperImage {
  id: string;
  blob: Blob;
  name?: string;
  marketId?: string;
}
export interface WallpaperSlideshow {
  enabled: boolean;
  intervalSeconds: number;
}
const DEFAULT_WALLPAPER_SLIDESHOW: WallpaperSlideshow = {
  enabled: false,
  intervalSeconds: 300,
};
export function isWallpaperInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 5 && value <= 86400;
}
export interface WallpaperRecord {
  source: WallpaperSource;
  images: WallpaperImage[];
  selectedImageId: string | null;
  slideshow: WallpaperSlideshow;
  appearance?: WallpaperAppearance;
}
export function getSelectedWallpaperImage(record: WallpaperRecord) {
  return record.images.find((image) => image.id === record.selectedImageId);
}
/** 旧单图只在读取边界归一，不把同一 Blob 同时保留在旧字段与新图集中。 */
export function normalizeWallpaperRecord(input: unknown): WallpaperRecord {
  const value = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const images: WallpaperImage[] = [];
  if (Array.isArray(value.images)) {
    for (const item of value.images) {
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.id !== "string" ||
        !item.id ||
        images.some((image) => image.id === item.id) ||
        !(item.blob instanceof Blob) ||
        !isWallpaperImage(item.blob)
      )
        continue;
      images.push({
        id: item.id,
        blob: item.blob,
        ...(typeof item.name === "string" ? { name: item.name } : {}),
        ...(typeof item.marketId === "string" ? { marketId: item.marketId } : {}),
      });
    }
  } else if (value.image instanceof Blob && isWallpaperImage(value.image)) {
    images.push({
      id: "legacy-image",
      blob: value.image,
      ...(typeof value.marketId === "string" ? { marketId: value.marketId } : {}),
    });
  }
  const slideshow =
    value.slideshow && typeof value.slideshow === "object"
      ? (value.slideshow as Partial<WallpaperSlideshow>)
      : {};
  return {
    source: WALLPAPER_SOURCES.includes(value.source as WallpaperSource)
      ? (value.source as WallpaperSource)
      : "none",
    images,
    selectedImageId:
      images.find((image) => image.id === value.selectedImageId)?.id ?? images[0]?.id ?? null,
    slideshow: {
      enabled: slideshow.enabled === true,
      intervalSeconds: isWallpaperInterval(slideshow.intervalSeconds)
        ? slideshow.intervalSeconds
        : DEFAULT_WALLPAPER_SLIDESHOW.intervalSeconds,
    },
    ...(value.appearance ? { appearance: value.appearance as WallpaperAppearance } : {}),
  };
}
export interface WallpaperStorage {
  read(): Promise<unknown>;
  write(record: WallpaperRecord): Promise<void>;
}
// 壁纸不设产品级体积/像素上限，仍以格式与浏览器实际解码结果为准。
export function isWallpaperImage(image: Blob): boolean {
  return (
    image.size > 0 &&
    ["image/png", "image/jpeg", "image/webp", "image/avif", "image/gif"].includes(image.type)
  );
}

export async function decodeWallpaperImage(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("Invalid image dimensions");
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("lcode-local-appearance", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("wallpaper");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Wallpaper storage is busy"));
  });
}

async function transaction(mode: IDBTransactionMode, record?: WallpaperRecord) {
  const db = await database();
  try {
    return await new Promise<WallpaperRecord | undefined>((resolve, reject) => {
      const tx = db.transaction("wallpaper", mode);
      const request =
        mode === "readonly"
          ? tx.objectStore("wallpaper").get("current")
          : tx.objectStore("wallpaper").put(record, "current");
      tx.oncomplete = () => resolve(mode === "readonly" ? request.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("Wallpaper storage aborted"));
    });
  } finally {
    db.close();
  }
}

export const wallpaperStorage: WallpaperStorage = {
  read: () => transaction("readonly"),
  write: async (record) => {
    await transaction("readwrite", record);
  },
};
