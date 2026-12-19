import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  WCAG_AA_NORMAL_TEXT_CONTRAST,
  blendRgbOverBase,
  parseCssRgbString,
  resolveWallpaperAdaptiveContrast,
  shouldDowngradeBackdropFilter,
  wcagContrastRatio,
} from "./wallpaperContrast.js";

test("X02 wallpaperContrast guarantees >= 4.5:1 WCAG AA ink selection and minimal scrim boost on mid-tone wallpapers", () => {
  const brightWallpaper = resolveWallpaperAdaptiveContrast({
    sampleRgb: { r: 245, g: 245, b: 250 },
    themeBaseRgb: { r: 255, g: 255, b: 255 },
    maskOpacity: 0.2,
  });
  assert.equal(brightWallpaper.polarity, "dark-ink");
  assert.ok(brightWallpaper.contrastRatio >= WCAG_AA_NORMAL_TEXT_CONTRAST);
  assert.equal(brightWallpaper.recommendedMaskOpacity, 0.2);

  const darkWallpaper = resolveWallpaperAdaptiveContrast({
    sampleRgb: { r: 12, g: 16, b: 28 },
    themeBaseRgb: { r: 15, g: 23, b: 42 },
    maskOpacity: 0.2,
  });
  assert.equal(darkWallpaper.polarity, "light-ink");
  assert.ok(darkWallpaper.contrastRatio >= WCAG_AA_NORMAL_TEXT_CONTRAST);
  assert.equal(darkWallpaper.recommendedMaskOpacity, 0.2);

  // 低遮罩中灰壁纸叠加暗色主题时，若原始遮罩对比度不足 4.5:1，应自动拉升最小遮罩补强至达标
  const midGreyWithLowMask = resolveWallpaperAdaptiveContrast({
    sampleRgb: { r: 140, g: 140, b: 145 },
    themeBaseRgb: { r: 15, g: 23, b: 42 },
    maskOpacity: 0.05,
  });
  assert.ok(midGreyWithLowMask.contrastRatio >= WCAG_AA_NORMAL_TEXT_CONTRAST);
  assert.ok(midGreyWithLowMask.recommendedMaskOpacity >= 0.05);

  assert.deepEqual(parseCssRgbString("rgba(15, 23, 42, 0.8)"), { r: 15, g: 23, b: 42 });
  assert.deepEqual(parseCssRgbString("#dbc09f"), { r: 219, g: 192, b: 159 });
  assert.deepEqual(parseCssRgbString("#fff"), { r: 255, g: 255, b: 255 });
  // Electron 透明根背景返回 rgba(0, 0, 0, 0)，不能被误解析为纯黑导致浅色主题反色。
  assert.equal(parseCssRgbString("rgba(0, 0, 0, 0)"), null);
  assert.equal(parseCssRgbString("rgb(0 0 0 / 0%)"), null);
  assert.equal(parseCssRgbString("transparent"), null);
  assert.ok(wcagContrastRatio({ r: 255, g: 255, b: 255 }, { r: 0, g: 0, b: 0 }) > 20);
  assert.deepEqual(blendRgbOverBase({ r: 100, g: 100, b: 100 }, { r: 200, g: 200, b: 200 }, 0.5), {
    r: 150,
    g: 150,
    b: 150,
  });
});

test("light and dark themes preserve native foreground ink polarity and only boost mask when needed", async () => {
  // 素笺褐（kraft）+ 明亮动漫壁纸：保持原生深棕文字，不额外糊遮罩、绝不反白字。
  const kraftWithBrightAnime = resolveWallpaperAdaptiveContrast({
    sampleRgb: { r: 200, g: 185, b: 205 },
    themeBaseRgb: { r: 219, g: 192, b: 159 },
    themeForegroundRgb: { r: 44, g: 29, b: 17 },
    maskOpacity: 0.25,
  });
  assert.equal(kraftWithBrightAnime.polarity, "dark-ink");
  assert.equal(kraftWithBrightAnime.recommendedMaskOpacity, 0.25);
  assert.ok(kraftWithBrightAnime.contrastRatio >= WCAG_AA_NORMAL_TEXT_CONTRAST);

  // 远山绿（forest-dark 浅底主题）+ 深黑壁纸低遮罩：仍保留深色原生字，只补强浅绿遮罩至达标。
  const forestWithDarkWallpaper = resolveWallpaperAdaptiveContrast({
    sampleRgb: { r: 12, g: 14, b: 18 },
    themeBaseRgb: { r: 241, g: 247, b: 237 },
    themeForegroundRgb: { r: 26, g: 43, b: 28 },
    maskOpacity: 0.1,
  });
  assert.equal(forestWithDarkWallpaper.polarity, "dark-ink");
  assert.ok(forestWithDarkWallpaper.recommendedMaskOpacity > 0.1);
  assert.ok(forestWithDarkWallpaper.contrastRatio >= WCAG_AA_NORMAL_TEXT_CONTRAST);

  // 暗夜黑 + 纯白壁纸低遮罩：保留亮白原生字，仅补强暗遮罩至达标。
  const darkWithWhiteWallpaper = resolveWallpaperAdaptiveContrast({
    sampleRgb: { r: 248, g: 248, b: 250 },
    themeBaseRgb: { r: 12, g: 12, b: 14 },
    themeForegroundRgb: { r: 248, g: 250, b: 252 },
    maskOpacity: 0.1,
  });
  assert.equal(darkWithWhiteWallpaper.polarity, "light-ink");
  assert.ok(darkWithWhiteWallpaper.recommendedMaskOpacity > 0.1);
  assert.ok(darkWithWhiteWallpaper.contrastRatio >= WCAG_AA_NORMAL_TEXT_CONTRAST);

  // 防止回归：wallpaper.css 不得覆写全局 --color-foreground / --color-foreground-subtle 污染实底输入框。
  const css = await readFile(new URL("./wallpaper.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /--color-foreground\s*:/);
  assert.doesNotMatch(css, /--color-foreground-subtle\s*:/);
});

test("X02 shouldDowngradeBackdropFilter triggers on Linux desktop and reducedTransparency, not Windows/macOS/Android", () => {
  assert.equal(
    shouldDowngradeBackdropFilter({
      platform: "Linux x86_64",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
    }),
    true,
  );
  assert.equal(
    shouldDowngradeBackdropFilter({
      platform: "Win32",
      userAgent: "Mozilla/5.0 (Windows NT 10.0)",
    }),
    false,
  );
  assert.equal(
    shouldDowngradeBackdropFilter({
      platform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
    }),
    false,
  );
  assert.equal(
    shouldDowngradeBackdropFilter({
      platform: "Linux armv8l",
      userAgent: "Mozilla/5.0 (Linux; Android 14)",
    }),
    false,
  );
  assert.equal(
    shouldDowngradeBackdropFilter({ platform: "Win32", userAgent: "", reducedTransparency: true }),
    true,
  );
});
