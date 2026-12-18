import { useEffect, useRef, useState } from "react";
import { useWallpaper } from "@/features/app-shell/wallpaper/hooks/useWallpaper.js";
import { WallpaperImages } from "./WallpaperImages.js";
import { useAemeathWallpaper } from "@/features/app-shell/wallpaper/hooks/useAemeathWallpaper.js";
import type {
  WallpaperRecord,
  WallpaperImage,
} from "@/features/app-shell/wallpaper/store/wallpaperStorage.js";
import { useWallpaperSlideshow } from "@/features/app-shell/wallpaper/hooks/useWallpaperSlideshow.js";
import type { WallpaperAppearance } from "@/features/app-shell/wallpaper/store/wallpaperAppearance.js";
import { releaseMediaDecoder } from "@/shared/lib/releaseMediaDecoder.js";
import {
  getWindowVisualActivity,
  subscribeWindowVisualActivity,
} from "@/shared/lib/windowVisualActivity.js";
import { cn } from "@/shared/lib/utils.js";
import {
  parseCssRgbString,
  resolveWallpaperAdaptiveContrast,
  sampleImageElementAverageRgb,
  shouldDowngradeBackdropFilter,
  type WallpaperAdaptiveContrast,
} from "./wallpaperContrast.js";

function AemeathWallpaper({
  reduced,
  onReady,
}: {
  reduced: boolean;
  onReady(value: boolean): void;
}) {
  const container = useAemeathWallpaper(reduced, onReady);
  return <div ref={container} className="h-full w-full" />;
}

function WallpaperMedia({
  record,
  url,
  reduced,
  paused,
  onReady,
  fill,
  image,
}: {
  record: WallpaperRecord;
  image?: WallpaperImage;
  fill: WallpaperAppearance["fill"];
  url?: string;
  reduced: boolean;
  paused: boolean;
  onReady(value: boolean): void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (url && element.getAttribute("src") !== url) element.setAttribute("src", url);
    if (reduced || paused) element.pause();
    else
      void element.play().catch(() => {
        /* 自动播放拒绝时保留已解码静帧。 */
      });
  }, [reduced, paused, url]);
  useEffect(() => {
    const element = video.current;
    if (element && url && element.getAttribute("src") !== url) element.setAttribute("src", url);
    return () => {
      if (element) {
        releaseMediaDecoder(element);
      }
    };
  }, [record.source, url]);
  if (record.source === "custom" && image)
    return (
      <WallpaperImages
        image={image}
        fill={fill}
        reduced={reduced}
        paused={paused}
        onReady={onReady}
      />
    );
  if (record.source === "aemeath" && url)
    // Canvas 展示器已有后台停钟/恢复续播；不能把后台并入 reduced 而重绘睁眼静帧。
    return <AemeathWallpaper reduced={reduced} onReady={onReady} />;
  if (record.source === "baili" && url)
    return (
      <video
        ref={video}
        src={url}
        muted
        loop
        playsInline
        preload="auto"
        className="h-full w-full object-cover"
        style={{ objectFit: fill === "cover" || fill === "contain" ? fill : "none" }}
        data-testid="wallpaper-video"
        onLoadedData={() => onReady(true)}
        onError={() => onReady(false)}
      />
    );
  return null;
}

export function WorkspaceWallpaper({ active = true }: { active?: boolean }) {
  const { record, image, appearance, supported, builtinUrl } = useWallpaper();
  const layer = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  // 复用单一窗口视觉活跃度所有者：初始不读 !document.hasFocus() 兼容 showInactive()，
  // 且失焦后经锁屏/遮挡恢复可见但仍无焦点时保持暂停，直到用户真正激活窗口。
  const [windowActive, setWindowActive] = useState(
    () => getWindowVisualActivity(typeof document !== "undefined" ? document : undefined).active,
  );
  const [starting, setStarting] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("lcode-startup-active"),
  );
  const [reduced, setReduced] = useState(
    () =>
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [ready, setReady] = useState(false);
  const [adaptiveContrast, setAdaptiveContrast] = useState<WallpaperAdaptiveContrast | null>(null);
  const hasCustomImage = record.source === "custom" && Boolean(image);
  // 最小化曾卸载壁纸并清空 ready，恢复解码前右侧会露出主题底色；后台只暂停，保留展示实例。
  const enabled = supported && active && visible && !starting && record.source !== "none";
  const playbackPaused = !windowActive;
  useWallpaperSlideshow(enabled && !playbackPaused && !reduced);
  useEffect(() => {
    if (!supported || !layer.current) return;
    const shell = layer.current.parentElement!;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry?.isIntersecting ?? false),
    );
    observer.observe(shell);
    setWindowActive(getWindowVisualActivity(document).active);
    const unsubscribeActivity = subscribeWindowVisualActivity(document, window, (state) => {
      setWindowActive(state.active);
    });
    const startup = new MutationObserver(() =>
      setStarting(document.documentElement.classList.contains("lcode-startup-active")),
    );
    startup.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setReduced(motion.matches);
    motion.addEventListener("change", change);
    return () => {
      observer.disconnect();
      startup.disconnect();
      unsubscribeActivity();
      motion.removeEventListener("change", change);
    };
  }, [supported]);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const reducedTransparency =
      typeof matchMedia === "function" &&
      matchMedia("(prefers-reduced-transparency: reduce)").matches;
    if (shouldDowngradeBackdropFilter({ reducedTransparency })) {
      document.documentElement.setAttribute("data-lcode-backdrop-downgrade", "true");
    }
  }, []);
  useEffect(() => {
    const shell = layer.current?.parentElement;
    if (!shell || !enabled || !ready) {
      setAdaptiveContrast(null);
      shell?.removeAttribute("data-wallpaper-contrast");
      shell?.style.removeProperty("--wallpaper-adaptive-ink");
      shell?.style.removeProperty("--wallpaper-adaptive-ink-subtle");
      return;
    }
    const img = layer.current?.querySelector("img") ?? null;
    const themeBg = parseCssRgbString(
      typeof getComputedStyle === "function" ? getComputedStyle(document.body).backgroundColor : "",
    ) ?? { r: 24, g: 24, b: 27 };
    const sampled = sampleImageElementAverageRgb(img) ?? themeBg;
    const computed = resolveWallpaperAdaptiveContrast({
      sampleRgb: sampled,
      themeBaseRgb: themeBg,
      maskOpacity: appearance.maskOpacity,
      panelOpacity: appearance.panelOpacity,
    });
    setAdaptiveContrast(computed);
    shell.setAttribute("data-wallpaper-contrast", computed.polarity);
    shell.style.setProperty("--wallpaper-adaptive-ink", computed.inkColor);
    shell.style.setProperty("--wallpaper-adaptive-ink-subtle", computed.subtleInkColor);
    return () => {
      shell.removeAttribute("data-wallpaper-contrast");
      shell.style.removeProperty("--wallpaper-adaptive-ink");
      shell.style.removeProperty("--wallpaper-adaptive-ink-subtle");
    };
  }, [enabled, ready, image?.id, appearance.maskOpacity, appearance.panelOpacity]);
  useEffect(() => {
    const shell = layer.current?.parentElement;
    if (enabled && ready) shell?.setAttribute("data-wallpaper-active", "true");
    else shell?.removeAttribute("data-wallpaper-active");
    return () => shell?.removeAttribute("data-wallpaper-active");
  }, [enabled, ready]);
  useEffect(() => {
    const shell = layer.current?.parentElement;
    if (!shell || !supported) return;
    shell.style.setProperty("--wallpaper-panel-opacity", `${appearance.panelOpacity * 100}%`);
    return () => {
      shell.style.removeProperty("--wallpaper-panel-opacity");
    };
  }, [supported, appearance.panelOpacity]);
  useEffect(() => {
    setReady(false);
  }, [record.source, hasCustomImage, enabled]);
  if (!supported) return null;
  const url =
    record.source === "baili" || record.source === "aemeath"
      ? builtinUrl(record.source)
      : undefined;
  return (
    <div
      ref={layer}
      aria-hidden="true"
      // Windows 动画 AVIF 与最高档滤镜动效叠加时会闪回底色；让可见壁纸保有独立合成边界。
      className={cn(
        "pointer-events-none absolute inset-0 -z-10 overflow-hidden",
        enabled && "transform-gpu",
      )}
      data-testid="workspace-wallpaper"
    >
      {enabled ? (
        <>
          <div
            className="absolute inset-0"
            data-testid="wallpaper-media"
            style={{ filter: appearance.blur ? `blur(${appearance.blur}px)` : undefined }}
          >
            <WallpaperMedia
              key={record.source}
              record={record}
              image={image}
              fill={appearance.fill}
              url={url}
              reduced={reduced}
              paused={playbackPaused}
              onReady={setReady}
            />
          </div>
          <div
            className="absolute inset-0"
            data-wallpaper-tint="true"
            style={{
              opacity: Math.max(
                appearance.maskOpacity,
                adaptiveContrast?.recommendedMaskOpacity ?? appearance.maskOpacity,
              ),
            }}
          />
        </>
      ) : null}
    </div>
  );
}
