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

function evaluateInkForBackground(bg: RgbColor): {
  polarity: WallpaperContrastPolarity;
  inkColor: string;
  subtleInkColor: string;
  contrastRatio: number;
} {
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
 * 计算壁纸与当前主题遮罩/面板叠加后的自适应文字极性；
 * 若当前遮罩下最高对比度仍低于 WCAG 4.5:1，逐步提升推荐遮罩不透明度直至达标（封顶 0.92）。
 */
export function resolveWallpaperAdaptiveContrast(options: {
  sampleRgb: RgbColor;
  themeBaseRgb: RgbColor;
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
  let evaluated = evaluateInkForBackground(effectiveBg(bestMask));

  if (evaluated.contrastRatio < minContrast && bestMask < MAX_AUTO_MASK_OPACITY) {
    // 步进 0.02 搜索满足 WCAG 4.5:1 的最小遮罩补强，保持壁纸尽量通透。
    for (
      let step = Math.ceil(bestMask * 50) + 1;
      step <= Math.floor(MAX_AUTO_MASK_OPACITY * 50);
      step += 1
    ) {
      const candidateMask = Math.min(MAX_AUTO_MASK_OPACITY, step / 50);
      const nextEval = evaluateInkForBackground(effectiveBg(candidateMask));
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

export function parseCssRgbString(value: string | null | undefined): RgbColor | null {
  if (!value) return null;
  const match = /rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/iu.exec(value);
  if (!match) return null;
  return {
    r: clampByte(Number(match[1])),
    g: clampByte(Number(match[2])),
    b: clampByte(Number(match[3])),
  };
}

export function sampleImageElementAverageRgb(img: HTMLImageElement | null): RgbColor | null {
  if (!img || typeof document === "undefined" || !img.complete || img.naturalWidth <= 0) {
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    let r = 0;
    let g = 0;
    let b = 0;
    const pixels = data.length / 4;
    if (pixels <= 0) return null;
    for (let i = 0; i < data.length; i += 4) {
      r += data[i] ?? 0;
      g += data[i + 1] ?? 0;
      b += data[i + 2] ?? 0;
    }
    return {
      r: clampByte(r / pixels),
      g: clampByte(g / pixels),
      b: clampByte(b / pixels),
    };
  } catch {
    return null;
  }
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
