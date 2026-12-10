import { useEffect, useState } from "react";
import type { WallpaperImage } from "@/features/app-shell/wallpaper/store/wallpaperStorage.js";

/** 每个已挂载图片层持有其 Blob URL；旧图在交叉淡化结束卸载时释放。 */
export function useWallpaperMedia(image?: WallpaperImage) {
  const [still, setStill] = useState<{ image: Blob; url: string }>();
  useEffect(() => {
    if (!image) return;
    const url = URL.createObjectURL(image.blob);
    setStill({ image: image.blob, url });
    return () => URL.revokeObjectURL(url);
  }, [image?.blob]);
  return image && still?.image === image.blob ? still.url : undefined;
}
