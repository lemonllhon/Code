import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const THEMES = [
  "zai-light",
  "zai-dark",
  "sepia-light",
  "midnight-blue",
  "forest-dark",
  "cinnabar",
  "inkpurple",
  "kraft",
];

// 覆盖基础、AI 能力、编码与备份等重构分区，验证多主题对比度、卡片分层、无横向溢出。
const CORE_SECTIONS_ZH = [
  "常规",
  "配置",
  "外观",
  "代理",
  "用量状态栏",
  "键盘快捷键",
  "提示词",
  "记忆",
  "语言服务器",
  "项目管理",
  "Git 管理",
  "自动备份",
];

const SCREENSHOT_THEMES = new Set([
  "zai-light",
  "zai-dark",
  "sepia-light",
  "cinnabar",
  "inkpurple",
  "kraft",
]);

function readThemeContrastMetrics(page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    const toRgb = (value) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    };
    const lum = (value) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data)
        .slice(0, 3)
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    };
    const contrast = (fg, bg) => {
      const a = lum(fg);
      const b = lum(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const style = getComputedStyle(document.documentElement);
    const background = toRgb(style.getPropertyValue("--color-background").trim());
    const card = toRgb(style.getPropertyValue("--color-card").trim());
    const surface = toRgb(style.getPropertyValue("--color-surface").trim());
    const foreground = toRgb(style.getPropertyValue("--color-foreground").trim());
    const subtle = toRgb(style.getPropertyValue("--color-foreground-subtle").trim());
    const brand = toRgb(style.getPropertyValue("--color-brand").trim());
    return {
      background,
      card,
      surface,
      fgOnCard: contrast(foreground, card),
      subtleOnCard: contrast(subtle, card),
      brandOnCard: contrast(brand, card),
      fgOnSurface: contrast(foreground, surface),
    };
  });
}

test(
  "重构后的全部设置页面在 8 套主题与桌面/手机视口下保持高对比、分层清晰且零横向溢出",
  { timeout: 240_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const screenshotDir = process.env.LCODE_TEST_SCREENSHOT_DIR;
    if (screenshotDir) {
      await mkdir(screenshotDir, { recursive: true });
    }

    // 1) 在 zai-dark 和 kraft 下遍历全部可见设置导航分区，检查页面零报错、零横向溢出。
    for (const sweepTheme of ["zai-dark", "kraft"]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
      try {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/mobile-layout.html?view=settings&lang=zh&theme=${sweepTheme}`,
          { timeout: 60_000 },
        );
        const nav = page.getByRole("navigation", { name: "主要项", exact: true });
        await nav.waitFor();
        const sectionNames = await nav.evaluate((el) =>
          [...el.querySelectorAll('[role="group"] button')]
            .map((btn) => btn.getAttribute("aria-label") ?? "")
            .filter(Boolean),
        );
        assert.ok(sectionNames.length >= 12, `expected >= 12 sections, got ${sectionNames.length}`);

        for (const name of sectionNames) {
          const btn = nav.getByRole("button", { name, exact: true });
          await btn.click();
          await page.waitForTimeout(60);
          assert.equal(await btn.getAttribute("aria-current"), "page");
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth,
          );
          assert.equal(overflow, false, `${sweepTheme} desktop overflow on section "${name}"`);

          if (screenshotDir && CORE_SECTIONS_ZH.includes(name)) {
            const slug = name.replace(/[^\w\u4e00-\u9fff]+/gu, "-");
            await page.screenshot({
              path: `${screenshotDir}/desktop-${sweepTheme}-${slug}.png`,
            });
          }
        }
        assert.deepEqual(errors, [], `${sweepTheme}: ${diagnostics()}`);
      } finally {
        await page.close();
      }
    }

    // 2) 全 8 套主题检查语义色对比度（foreground/subtle/brand on card & surface）并抓拍代表页。
    for (const theme of THEMES) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
      try {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/mobile-layout.html?view=settings&lang=zh&theme=${theme}`,
          { timeout: 60_000 },
        );
        const nav = page.getByRole("navigation", { name: "主要项", exact: true });
        await nav.waitFor();

        const metrics = await readThemeContrastMetrics(page);
        assert.notEqual(metrics.card, metrics.background, `${theme}: card must elevate over bg`);
        assert.ok(metrics.fgOnCard >= 4.5, `${theme} fg/card: ${metrics.fgOnCard}`);
        assert.ok(metrics.subtleOnCard >= 4.5, `${theme} subtle/card: ${metrics.subtleOnCard}`);
        assert.ok(metrics.brandOnCard >= 4.5, `${theme} brand/card: ${metrics.brandOnCard}`);
        assert.ok(metrics.fgOnSurface >= 4.5, `${theme} fg/surface: ${metrics.fgOnSurface}`);

        if (screenshotDir && SCREENSHOT_THEMES.has(theme)) {
          await page.waitForTimeout(180);
          await page.screenshot({ path: `${screenshotDir}/theme-${theme}-general.png` });
          for (const section of ["外观", "代理", "记忆"]) {
            const btn = nav.getByRole("button", { name: section, exact: true });
            if (await btn.count()) {
              await btn.click();
              await page.waitForTimeout(80);
              const overflow = await page.evaluate(
                () => document.documentElement.scrollWidth > window.innerWidth,
              );
              assert.equal(overflow, false, `${theme} overflow on "${section}"`);
              await page.screenshot({
                path: `${screenshotDir}/theme-${theme}-${section}.png`,
              });
            }
          }
        }
        assert.deepEqual(errors, [], `${theme}: ${diagnostics()}`);
      } finally {
        await page.close();
      }
    }

    // 3) 手机 390×844 + 20px 大字号检查关键设置页零横向溢出。
    for (const mobileTheme of ["zai-light", "zai-dark", "kraft", "cinnabar"]) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
      try {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/mobile-layout.html?view=settings&lang=zh&theme=${mobileTheme}&font=20`,
          { timeout: 60_000 },
        );
        const nav = page.getByRole("navigation", { name: "主要项", exact: true });
        await nav.waitFor();

        for (const section of ["常规", "外观", "用量状态栏", "代理", "键盘快捷键", "记忆"]) {
          const btn = nav.getByRole("button", { name: section, exact: true });
          if (await btn.count()) {
            await btn.click();
            await page.waitForTimeout(60);
            const overflow = await page.evaluate(
              () => document.documentElement.scrollWidth > window.innerWidth,
            );
            assert.equal(
              overflow,
              false,
              `mobile 390px ${mobileTheme} font=20 overflow on "${section}"`,
            );
            if (screenshotDir && (mobileTheme === "kraft" || mobileTheme === "zai-dark")) {
              await page.screenshot({
                path: `${screenshotDir}/mobile-${mobileTheme}-${section}.png`,
              });
            }
          }
        }
        assert.deepEqual(errors, [], `mobile ${mobileTheme}: ${diagnostics()}`);
      } finally {
        await page.close();
      }
    }
  },
);
