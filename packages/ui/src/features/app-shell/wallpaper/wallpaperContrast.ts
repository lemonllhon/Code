export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export type WallpaperContrastPolarity = "light-ink" | "dark-ink";

export interface WallpaperAdaptiveContrast {
  polarity: WallpaperContrastPolarity;
  inkColor: string;
  subtleInkColor: string;
  contrastRatio: number;
  recommendedMaskOpacity: number;
}

export const WCAG_AA_NORMAL_TEXT_CONTRAST = 4.5;
const LIGHT_INK_RGB: RgbColor = { r: 248, g: 250, b: 252 }; // #f8fafc
const DARK_INK_RGB: RgbColor = { r: 15, g: 23, b: 42 }; // #0f172a
const LIGHT_INK_HEX = "#f8fafc";
const LIGHT_SUBTLE_HEX = "#cbd5e1";
const DARK_INK_HEX = "#0f172a";
const DARK_SUBTLE_HEX = "#334155";
const MAX_AUTO_MASK_OPACITY = 0.92;

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function rgbToHex(rgb: RgbColor): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

export function srgbChannelToLinear(channel: number): number {
  const c = Math.max(0, Math.min(255, channel)) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb: RgbColor): number {
  return (
    0.2126 * srgbChannelToLinear(rgb.r) +
    0.7152 * srgbChannelToLinear(rgb.g) +
    0.0722 * srgbChannelToLinear(rgb.b)
  );
}

export function wcagContrastRatio(a: RgbColor, b: RgbColor): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

export function blendRgbOverBase(base: RgbColor, overlay: RgbColor, alpha: number): RgbColor {
  const a = Math.max(0, Math.min(1, alpha));
  return {
    r: clampByte(overlay.r * a + base.r * (1 - a)),
    g: clampByte(overlay.g * a + base.g * (1 - a)),
    b: clampByte(overlay.b * a + base.b * (1 - a)),
  };
}

function evaluateInkForBackground(
  bg: RgbColor,
  fixedForegroundRgb?: RgbColor,
): {
  polarity: WallpaperContrastPolarity;
  inkColor: string;
  subtleInkColor: string;
  contrastRatio: number;
} {
  // 原因：LCode 8 套主题与实底输入框各自拥有完整前景色体系，不能在浅色主题下强行翻转成白字。
  // 修复依据：传入当前主题真实前景色时，仅围绕该原生墨水核算 WCAG 对比度并按需补强遮罩。
  if (fixedForegroundRgb) {
    const isLightInk = relativeLuminance(fixedForegroundRgb) > 0.5;
    return {
      polarity: isLightInk ? "light-ink" : "dark-ink",
      inkColor: rgbToHex(fixedForegroundRgb),
      subtleInkColor: isLightInk ? LIGHT_SUBTLE_HEX : DARK_SUBTLE_HEX,
      contrastRatio: wcagContrastRatio(bg, fixedForegroundRgb),
    };
  }
  const lightRatio = wcagContrastRatio(bg, LIGHT_INK_RGB);
  const darkRatio = wcagContrastRatio(bg, DARK_INK_RGB);
  if (lightRatio >= darkRatio) {
    return {
      polarity: "light-ink",
      inkColor: LIGHT_INK_HEX,
      subtleInkColor: LIGHT_SUBTLE_HEX,
      contrastRatio: lightRatio,
    };
  }
  return {
    polarity: "dark-ink",
    inkColor: DARK_INK_HEX,
    subtleInkColor: DARK_SUBTLE_HEX,
    contrastRatio: darkRatio,
  };
}

/**
 * 计算壁纸与当前主题遮罩/面板叠加后的对比度与最小遮罩补强：
 * 传入 `themeForegroundRgb` 时始终以当前主题原生前景色为目标，避免浅色主题反色导致白底白字；
 * 若当前遮罩下对比度低于 WCAG 4.5:1，逐步提升推荐遮罩不透明度直至达标（封顶 0.92）。
 */
export function resolveWallpaperAdaptiveContrast(options: {
  sampleRgb: RgbColor;
  themeBaseRgb: RgbColor;
  themeForegroundRgb?: RgbColor;
  maskOpacity: number;
  panelOpacity?: number;
  minContrast?: number;
}): WallpaperAdaptiveContrast {
  const minContrast = options.minContrast ?? WCAG_AA_NORMAL_TEXT_CONTRAST;
  const baseMask = Math.max(0, Math.min(0.99, options.maskOpacity));
  const panelOpacity = Math.max(0, Math.min(1, options.panelOpacity ?? 0));

  const effectiveBg = (mask: number): RgbColor => {
    const afterMask = blendRgbOverBase(options.sampleRgb, options.themeBaseRgb, mask);
    return panelOpacity > 0
      ? blendRgbOverBase(afterMask, options.themeBaseRgb, panelOpacity)
      : afterMask;
  };

  let bestMask = baseMask;
  let evaluated = evaluateInkForBackground(effectiveBg(bestMask), options.themeForegroundRgb);

  if (evaluated.contrastRatio < minContrast && bestMask < MAX_AUTO_MASK_OPACITY) {
    // 步进 0.02 搜索满足 WCAG 4.5:1 的最小遮罩补强，保持壁纸尽量通透。
    for (
      let step = Math.ceil(bestMask * 50) + 1;
      step <= Math.floor(MAX_AUTO_MASK_OPACITY * 50);
      step += 1
    ) {
      const candidateMask = Math.min(MAX_AUTO_MASK_OPACITY, step / 50);
      const nextEval = evaluateInkForBackground(
        effectiveBg(candidateMask),
        options.themeForegroundRgb,
      );
      bestMask = candidateMask;
      evaluated = nextEval;
      if (nextEval.contrastRatio >= minContrast) {
        break;
      }
    }
  }

  return {
    ...evaluated,
    recommendedMaskOpacity: Number(bestMask.toFixed(2)),
  };
}

/**
 * 解析 `rgb(...)` / `rgba(...)` / `#rgb` / `#rrggbb` 颜色为 RGB。
 * 原因：Electron 磨砂窗口的 `body` 背景固定为 `transparent`（`rgba(0, 0, 0, 0)`），
 * 旧实现忽略 alpha=0 直接解析为纯黑 `{0,0,0}`，导致所有浅色主题被误判为暗底。
 * 修复依据：显式检查 alpha 分量，透明色返回 `null`，避免错误回退。
 */
export function parseCssRgbString(value: string | null | undefined): RgbColor | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === "transparent") return null;

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1]!;
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0]! + hex[0]!, 16),
        g: parseInt(hex[1]! + hex[1]!, 16),
        b: parseInt(hex[2]! + hex[2]!, 16),
      };
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }

  const match =
    /rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+(\d*\.?\d+%?))?\s*\)/iu.exec(
      trimmed,
    );
  if (!match) return null;
  if (match[4] !== undefined) {
    const rawAlpha = match[4];
    const alpha = rawAlpha.endsWith("%") ? Number(rawAlpha.slice(0, -1)) / 100 : Number(rawAlpha);
    if (!Number.isFinite(alpha) || alpha <= 0) {
      return null;
    }
  }
  return {
    r: clampByte(Number(match[1])),
    g: clampByte(Number(match[2])),
    b: clampByte(Number(match[3])),
  };
}

export function sampleWallpaperMediaAverageRgb(
  media: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement | null,
): RgbColor | null {
  if (!media || typeof document === "undefined") {
    return null;
  }
  if (typeof HTMLImageElement !== "undefined" && media instanceof HTMLImageElement) {
    if (!media.complete || media.naturalWidth <= 0) return null;
  } else if (typeof HTMLCanvasElement !== "undefined" && media instanceof HTMLCanvasElement) {
    if (media.width <= 0 || media.height <= 0) return null;
  } else if (typeof HTMLVideoElement !== "undefined" && media instanceof HTMLVideoElement) {
    if (media.readyState < 2 || media.videoWidth <= 0) return null;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(media, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let opaquePixels = 0;
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i + 3] ?? 0) === 0) continue;
      r += data[i] ?? 0;
      g += data[i + 1] ?? 0;
      b += data[i + 2] ?? 0;
      opaquePixels += 1;
    }
    if (opaquePixels <= 0) return null;
    return {
      r: clampByte(r / opaquePixels),
      g: clampByte(g / opaquePixels),
      b: clampByte(b / opaquePixels),
    };
  } catch (sampleError) {
    // 跨域/Tainted Canvas 或解码中视频采样受限时返回 null，安全保留用户原始遮罩。
    void sampleError;
    return null;
  }
}

export function sampleImageElementAverageRgb(img: HTMLImageElement | null): RgbColor | null {
  return sampleWallpaperMediaAverageRgb(img);
}

/**
 * Linux 桌面（X11/Wayland 合成器）或系统开启减少透明时条件降级 backdrop-filter，
 * 避免毛玻璃合成卡顿或黑框；Windows / macOS 与 Android 移动浏览器不受影响。
 */
export function shouldDowngradeBackdropFilter(env?: {
  platform?: string;
  userAgent?: string;
  reducedTransparency?: boolean;
}): boolean {
  if (env?.reducedTransparency === true) return true;
  const platform =
    env?.platform ?? (typeof navigator !== "undefined" ? navigator.platform : "") ?? "";
  const ua = env?.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "") ?? "";
  const combined = `${platform} ${ua}`;
  if (/android/iu.test(combined)) return false;
  return /\blinux\b/iu.test(combined);
}
