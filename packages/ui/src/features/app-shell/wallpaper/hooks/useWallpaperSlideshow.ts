import { useEffect } from "react";
import { useWallpaperStore } from "@/features/app-shell/wallpaper/store/wallpaperStore.js";

/** 只对可见投影调度；推进由 store 按 expected ID 串行生效，不持久化播放游标。 */
export function useWallpaperSlideshow(active: boolean) {
  const source = useWallpaperStore((state) => state.record.source);
  const slideshow = useWallpaperStore((state) => state.record.slideshow);
  const count = useWallpaperStore((state) => state.record.images.length);
  const current = useWallpaperStore((state) => state.currentImageId);
  const busy = useWallpaperStore((state) => state.busy);
  const revision = useWallpaperStore((state) => state.playbackRevision);
  useEffect(() => {
    if (!active || busy || source !== "custom" || !slideshow.enabled || count < 2 || !current)
      return;
    const timer = setTimeout(() => {
      if (!document.hidden && !matchMedia("(prefers-reduced-motion: reduce)").matches)
        useWallpaperStore.getState().advanceSlideshow(current, revision);
    }, slideshow.intervalSeconds * 1000);
    return () => clearTimeout(timer);
  }, [active, busy, source, slideshow, count, current, revision]);
}
