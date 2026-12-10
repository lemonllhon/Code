import { useCallback, useEffect, useState } from "react";
import { useWallpaperMedia } from "@/features/app-shell/wallpaper/hooks/useWallpaperMedia.js";
import type { WallpaperImage } from "@/features/app-shell/wallpaper/store/wallpaperStorage.js";
import type { WallpaperAppearance } from "@/features/app-shell/wallpaper/store/wallpaperAppearance.js";
import { cn } from "@/shared/lib/utils.js";

interface ImageLayerProps {
  image: WallpaperImage;
  fill: WallpaperAppearance["fill"];
  reduced: boolean;
  paused: boolean;
  entering: boolean;
  onReady(value: boolean): void;
  onSettled(image: WallpaperImage): void;
}

function ImageLayer({
  image,
  fill,
  reduced,
  paused,
  entering,
  onReady,
  onSettled,
}: ImageLayerProps) {
  const url = useWallpaperMedia(image);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!loaded) return;
    onReady(true);
    // 解码期间动态效果偏好也可能变化，就绪后按最新偏好决定是否淡入。
    if (!entering || reduced) onSettled(image);
  }, [loaded, entering, reduced, image, onReady, onSettled]);
  return url ? (
    <div
      className={cn("absolute inset-0", entering && loaded && !reduced && "wallpaper-crossfade")}
      data-testid="wallpaper-static"
      data-wallpaper-entering={entering ? "true" : undefined}
      style={{
        opacity: entering && !loaded ? 0 : 1,
        // 后台保留同一次淡入和旧图，不用卸载或减少动态效果的直接替换来代替暂停。
        animationPlayState: paused ? "paused" : undefined,
        // 留白和透明像素也随新层淡入，避免旧图在动画结束时从这些区域突然消失。
        backgroundColor: "var(--color-background)",
        backgroundImage: `url("${url}")`,
        backgroundPosition: "center",
        backgroundSize: fill === "cover" || fill === "contain" ? fill : "auto",
        backgroundRepeat: fill === "tile" ? "repeat" : "no-repeat",
      }}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && event.animationName === "wallpaper-crossfade")
          onSettled(image);
      }}
    >
      <img
        src={url}
        alt=""
        className="h-full w-full opacity-0"
        data-testid="wallpaper-image"
        onLoad={async (event) => {
          const element = event.currentTarget;
          try {
            await element.decode();
            // 换图或隐藏后的解码结果可能晚到，不能重新激活已经卸载的媒体。
            if (!element.isConnected) return;
            setLoaded(true);
          } catch {
            if (element.isConnected) onReady(false);
          }
        }}
        onError={() => onReady(false)}
      />
    </div>
  ) : null;
}

export function WallpaperImages({
  image,
  fill,
  reduced,
  paused,
  onReady,
}: Omit<ImageLayerProps, "entering" | "onSettled">) {
  const [displayed, setDisplayed] = useState<WallpaperImage>();
  const hasDisplayed = Boolean(displayed);
  const settle = useCallback((next: WallpaperImage) => setDisplayed(next), []);
  const reportReady = useCallback(
    (value: boolean) => {
      if (value || !hasDisplayed) onReady(value);
    },
    [hasDisplayed, onReady],
  );
  // 先卸载旧图会空一帧；保留不透明旧层，直到新图解码并完成覆盖动画才释放。
  const images = displayed && displayed.id !== image.id ? [displayed, image] : [image];
  return images.map((item) => (
    <ImageLayer
      key={item.id}
      image={item}
      fill={fill}
      reduced={reduced}
      paused={paused}
      entering={Boolean(displayed && item.id !== displayed.id)}
      onReady={reportReady}
      onSettled={settle}
    />
  ));
}
