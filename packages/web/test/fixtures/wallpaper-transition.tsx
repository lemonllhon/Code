import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IPlatformService } from "@lcode/shared";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { WorkspaceShellSurface } from "@/features/app-shell/layout/WorkspaceShellSurface.js";
import { useWallpaperStore } from "@/features/app-shell/wallpaper/store/wallpaperStore.js";
import { applyTheme } from "@/styles/useTheme.js";
import "@lcode/ui/styles.css";

const query = new URLSearchParams(location.search);
const web = query.has("web");
const platform = {
  getBuiltinWallpaperUrl: web ? undefined : () => undefined,
} as unknown as IPlatformService;
applyTheme(query.has("dark") ? "zai-dark" : "zai-light");
const ready = web
  ? Promise.resolve()
  : (async () => {
      const images = await Promise.all(
        ["#ff0000", "#0000ff", "#00ff00"].map(
          (color) =>
            new Promise<Blob>((resolve) => {
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 32;
              const context = canvas.getContext("2d")!;
              context.fillStyle = color;
              context.fillRect(0, 0, 32, 32);
              canvas.toBlob((blob) => resolve(blob!));
            }),
        ),
      );
      await useWallpaperStore.getState().importImages(images.map((image) => ({ image })));
      await useWallpaperStore.getState().updateAppearance({ maskOpacity: 0, blur: 0 });
      await useWallpaperStore.getState().updateSlideshow({ intervalSeconds: 5 });
    })();

function Fixture() {
  const [active, setActive] = useState(true);
  Object.assign(window, {
    __wallpaperTransition: { ready, store: useWallpaperStore, visible: setActive, platform },
  });
  return (
    <PlatformProvider platform={platform}>
      <WorkspaceShellSurface
        isNativeDesktop={!web}
        isNarrowWebLayout={web}
        wallpaperVisible={active}
      >
        <main className="h-full w-full bg-background" />
      </WorkspaceShellSurface>
    </PlatformProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
