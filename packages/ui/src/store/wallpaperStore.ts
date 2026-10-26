import { create } from "zustand";
import {
  isWallpaperAppearance,
  normalizeWallpaperAppearance,
  type WallpaperAppearance,
} from "./wallpaperAppearance.js";
import {
  isWallpaperImage,
  WALLPAPER_SOURCES,
  wallpaperStorage,
  decodeWallpaperImage,
  normalizeWallpaperRecord,
  isWallpaperInterval,
  type WallpaperSlideshow,
  type WallpaperRecord,
  type WallpaperSource,
  type WallpaperStorage,
} from "./wallpaperStorage.js";
export type { WallpaperRecord } from "./wallpaperStorage.js";

interface WallpaperState {
  record: WallpaperRecord;
  currentImageId: string | null;
  playbackRevision: number;
  initialized: boolean;
  busy: boolean;
  failed: boolean;
  initialize(): Promise<void>;
  select(source: WallpaperSource): Promise<boolean>;
  importImage(image: Blob | (() => Promise<Blob>), marketId?: string): Promise<boolean>;
  importImages(
    images: { image: Blob | (() => Promise<Blob>); marketId?: string; name?: string }[],
  ): Promise<boolean>;
  selectImage(id: string): Promise<boolean>;
  updateSlideshow(patch: Partial<WallpaperSlideshow>): Promise<boolean>;
  advanceSlideshow(expectedImageId: string, expectedRevision: number): boolean;
  updateAppearance(patch: Partial<WallpaperAppearance>): Promise<boolean>;
  removeImage(id?: string): Promise<boolean>;
}

/** 本机装饰偏好不进入广播设置或 Host；一条串行写入路径持有图片与选择。 */
export function createWallpaperStore(
  storage: WallpaperStorage,
  decode: (image: Blob) => Promise<void> = decodeWallpaperImage,
) {
  let initialization: Promise<void> | undefined;
  let queue = Promise.resolve();
  let pending = 0;
  return create<WallpaperState>((set, get) => {
    const persist = (
      change: (record: WallpaperRecord) => WallpaperRecord | Promise<WallpaperRecord>,
      resetCurrent = false,
    ) => {
      pending++;
      set({ busy: true, failed: false, playbackRevision: get().playbackRevision + 1 });
      const initialized = get().initialize();
      const result = queue.then(async () => {
        await initialized;
        try {
          const record = await change(get().record);
          if (
            !WALLPAPER_SOURCES.includes(record.source) ||
            record.images.some((image) => !isWallpaperImage(image.blob)) ||
            !isWallpaperInterval(record.slideshow.intervalSeconds)
          )
            throw new Error("Invalid wallpaper");
          await storage.write(record);
          const currentImageId =
            !resetCurrent && record.images.some((image) => image.id === get().currentImageId)
              ? get().currentImageId
              : record.selectedImageId;
          set({ record, currentImageId, failed: false });
          return true;
        } catch {
          set({ failed: true });
          return false;
        } finally {
          pending--;
          set({ busy: pending > 0 });
        }
      });
      queue = result.then(() => {});
      return result;
    };
    const importImages: WallpaperState["importImages"] = (inputs) =>
      persist(async (record) => {
        if (!inputs.length) return record;
        const images = [...record.images];
        let selectedImageId: string | null = null;
        for (const input of inputs) {
          const existing =
            input.marketId && images.find((image) => image.marketId === input.marketId);
          if (existing) {
            selectedImageId ??= existing.id;
            continue;
          }
          const blob = typeof input.image === "function" ? await input.image() : input.image;
          if (!isWallpaperImage(blob)) throw new Error("Invalid image");
          await decode(blob);
          const image = {
            id: crypto.randomUUID(),
            blob,
            ...(input.marketId ? { marketId: input.marketId } : {}),
            ...(input.name ? { name: input.name } : {}),
          };
          images.push(image);
          selectedImageId ??= image.id;
        }
        return { ...record, source: "custom", images, selectedImageId };
      }, true);
    return {
      record: normalizeWallpaperRecord(undefined),
      currentImageId: null,
      playbackRevision: 0,
      initialized: false,
      busy: false,
      failed: false,
      initialize() {
        initialization ??= storage
          .read()
          .then((stored) => {
            const record = normalizeWallpaperRecord(stored);
            if (record.appearance)
              record.appearance = normalizeWallpaperAppearance(record.appearance);
            set({ record, currentImageId: record.selectedImageId });
          })
          .catch(() => {
            set({ failed: true });
          })
          .finally(() => {
            set({ initialized: true });
          });
        return initialization;
      },
      select: (source) => persist((record) => ({ ...record, source }), true),
      selectImage: (id) =>
        persist((record) => {
          if (!record.images.some((image) => image.id === id))
            throw new Error("Unknown wallpaper image");
          return { ...record, source: "custom", selectedImageId: id };
        }, true),
      // 删除仍排在下载/选择之后提交，只移除指定图片；最后一张删除后保留自选模式。
      removeImage: (id) =>
        persist((record) => {
          const removed = id ?? record.selectedImageId;
          const index = record.images.findIndex((image) => image.id === removed);
          const images = record.images.filter((image) => image.id !== removed);
          const selectedImageId =
            record.selectedImageId === removed
              ? (images[Math.min(Math.max(index, 0), images.length - 1)]?.id ?? null)
              : record.selectedImageId;
          return { ...record, images, selectedImageId };
        }),
      updateSlideshow: (patch) =>
        persist((record) => {
          const slideshow = { ...record.slideshow, ...patch };
          if (
            typeof slideshow.enabled !== "boolean" ||
            !isWallpaperInterval(slideshow.intervalSeconds)
          )
            throw new Error("Invalid slideshow");
          return { ...record, slideshow };
        }),
      advanceSlideshow(expectedImageId, expectedRevision) {
        // 手选同一张图片也会更新代次，避免旧计时在 A→A 或一轮后再次遇到 A 时提前翻页。
        const { record, busy, currentImageId, playbackRevision } = get();
        if (
          busy ||
          record.source !== "custom" ||
          !record.slideshow.enabled ||
          record.images.length < 2 ||
          currentImageId !== expectedImageId ||
          playbackRevision !== expectedRevision
        )
          return false;
        const index = record.images.findIndex((image) => image.id === currentImageId);
        set({
          currentImageId: record.images[(index + 1) % record.images.length]!.id,
          playbackRevision: playbackRevision + 1,
        });
        return true;
      },
      updateAppearance: (patch) =>
        persist((record) => {
          const appearance = { ...normalizeWallpaperAppearance(record.appearance), ...patch };
          if (!isWallpaperAppearance(appearance)) throw new Error("Invalid wallpaper appearance");
          return { ...record, appearance };
        }),
      importImages,
      importImage: (image, marketId) => importImages([{ image, marketId }]),
    };
  });
}

export const useWallpaperStore = createWallpaperStore(wallpaperStorage, decodeWallpaperImage);
