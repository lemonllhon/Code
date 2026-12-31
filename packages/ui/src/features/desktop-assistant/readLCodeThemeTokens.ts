import type { DesktopAssistantThemeTokens } from "@lcode/shared";

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function mixHex(a: string, b: string, ratio: number): string {
  const [ar, ag, ab] = parseHexRgb(a);
  const [br, bg, bb] = parseHexRgb(b);
  return rgbToHex(ar + (br - ar) * ratio, ag + (bg - ag) * ratio, ab + (bb - ab) * ratio);
}

function luminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * 通过 1x1 Canvas 采样把任意 CSS 颜色（hex / rgb / hsl / oklch / color-mix）
 * 安全转换成 `#RRGGBB`；在无 Canvas 的测试环境直接返回 fallback。
 */
function resolveCssColorToHex(
  ctx: CanvasRenderingContext2D | null,
  raw: string,
  fallback: string,
): string {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (!ctx) return fallback;
  try {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = fallback;
    ctx.fillStyle = trimmed;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    if (data[3] === 0) return fallback;
    return rgbToHex(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0);
  } catch {
    return fallback;
  }
}

export function readLCodeThemeSnapshot(): {
  theme: "light" | "dark";
  themeTokens: DesktopAssistantThemeTokens;
} | null {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return null;
  }
  const styles = window.getComputedStyle(document.documentElement);
  const bodyStyles = document.body ? window.getComputedStyle(document.body) : styles;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    ctx = canvas.getContext("2d", { willReadFrequently: true });
  } catch {
    ctx = null;
  }

  const pick = (vars: string[], fallback: string): string => {
    for (const name of vars) {
      const value = styles.getPropertyValue(name) || bodyStyles.getPropertyValue(name);
      if (value && value.trim()) {
        return resolveCssColorToHex(ctx, value, fallback);
      }
    }
    return fallback;
  };

  const isDarkClass =
    document.documentElement.classList.contains("dark") ||
    document.documentElement.getAttribute("data-theme") === "dark";

  const bg = pick(
    ["--color-menu", "--color-card", "--color-background", "--color-sidebar"],
    isDarkClass ? "#171a22" : "#ffffff",
  );
  const isLight = luminance(bg) > 128;
  const fg = pick(
    ["--color-foreground"],
    isLight ? "#161b26" : "#f3f5f9",
  );
  const surfaceFallback = isLight ? mixHex(bg, "#000000", 0.045) : mixHex(bg, "#ffffff", 0.06);
  const surface = pick(
    ["--color-surface", "--color-muted", "--color-background"],
    surfaceFallback,
  );
  const surfaceHover = isLight
    ? mixHex(surface, fg, 0.08)
    : mixHex(surface, "#ffffff", 0.09);
  const border = pick(
    ["--color-border"],
    isLight ? mixHex(bg, fg, 0.14) : mixHex(bg, "#ffffff", 0.12),
  );
  const subtle = pick(
    ["--color-foreground-subtle", "--color-muted-foreground"],
    mixHex(fg, bg, 0.42),
  );
  const muted = mixHex(fg, bg, 0.58);
  const accent = pick(["--color-primary"], isLight ? "#181c26" : "#8b5cf6");
  const btnFg = luminance(accent) > 155 ? "#141821" : "#ffffff";

  return {
    theme: isLight ? "light" : "dark",
    themeTokens: {
      bg,
      surface,
      surfaceHover,
      border,
      fg,
      subtle,
      muted,
      accent,
      btnFg,
    },
  };
}
