import { useEffect } from "react";
import { useWallpaperStore } from "@/features/app-shell/wallpaper/store/wallpaperStore.js";
import { useOptionalPlatform } from "@/shared/hooks/usePlatform.js";
import { normalizeWallpaperAppearance } from "@/features/app-shell/wallpaper/store/wallpaperAppearance.js";

export function useWallpaper() {
  const state = useWallpaperStore();
  const platform = useOptionalPlatform();
  const supported = Boolean(platform?.getBuiltinWallpaperUrl);
  useEffect(() => {
    if (supported) void state.initialize();
  }, [supported, state.initialize]);
  return {
    ...state,
    image: state.record.images.find((image) => image.id === state.currentImageId),
    appearance: normalizeWallpaperAppearance(state.record.appearance),
    supported,
    builtinUrl: (source: "baili" | "aemeath") => platform?.getBuiltinWallpaperUrl?.(source),
  };
}
