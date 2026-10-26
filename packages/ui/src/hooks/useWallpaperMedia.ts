import { useEffect, useState } from "react";
import type { WallpaperImage } from "@/store/wallpaperStorage.js";

/** 自选图片只持有当前 Blob 的对象 URL，切换或卸载时释放。 */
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
