import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const THEMES = [
  "zai-dark",
  "zai-light",
  "sepia-light",
  "midnight-blue",
  "forest-dark",
  "cinnabar",
  "inkpurple",
  "kraft",
];

test(
  "usage statistics calibrate 8 themes, keep contrast and fit desktop and mobile layouts",
  { timeout: 240_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    t.after(() => assert.deepEqual(errors, [], diagnostics()));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mkdir(".tmp/usage-themes", { recursive: true });

    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/usage-analytics.html?api-data&scenario=quota-rich&locale=zh-CN`,
      { timeout: 60_000 },
    );
    await page.getByTestId("oauth-usage-panel").waitFor();

    const chartPrimaryByTheme = new Map();
    const heatmapPeakByTheme = new Map();

    for (const theme of THEMES) {
      await page.evaluate((next) => window.__analytics.setTheme(next), theme);
      const tokens = await page.evaluate(() => {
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
        const surface = toRgb(style.getPropertyValue("--color-surface").trim());
        const card = toRgb(style.getPropertyValue("--color-card").trim());
        const foreground = toRgb(style.getPropertyValue("--color-foreground").trim());
        const subtle = toRgb(style.getPropertyValue("--color-foreground-subtle").trim());
        const heatmap0 = toRgb(style.getPropertyValue("--color-usage-heatmap-0").trim());
        const heatmap4 = toRgb(style.getPropertyValue("--color-usage-heatmap-4").trim());
        const chart1 = toRgb(style.getPropertyValue("--color-usage-chart-1").trim());
        const chart2 = toRgb(style.getPropertyValue("--color-usage-chart-2").trim());
        const chart3 = toRgb(style.getPropertyValue("--color-usage-chart-3").trim());
        return {
          surface,
          card,
          heatmap0,
          heatmap4,
          chart1,
          chart2,
          chart3,
          fgOnCard: contrast(foreground, card),
          subtleOnCard: contrast(subtle, card),
          fgOnSurface: contrast(foreground, surface),
        };
      });

      assert.notEqual(tokens.heatmap0, tokens.surface, `${theme}: zero heatmap cell vs surface`);
      assert.notEqual(tokens.heatmap4, tokens.heatmap0, `${theme}: peak heatmap vs zero cell`);
      assert.equal(
        new Set([tokens.chart1, tokens.chart2, tokens.chart3]).size,
        3,
        `${theme}: categorical chart colors must remain distinct`,
      );
      assert.ok(tokens.fgOnCard >= 4.5, `${theme} foreground/card: ${tokens.fgOnCard}`);
      assert.ok(tokens.subtleOnCard >= 4.5, `${theme} subtle/card: ${tokens.subtleOnCard}`);
      assert.ok(tokens.fgOnSurface >= 4.5, `${theme} foreground/surface: ${tokens.fgOnSurface}`);
      chartPrimaryByTheme.set(theme, tokens.chart1);
      heatmapPeakByTheme.set(theme, tokens.heatmap4);

      if (
        ["zai-dark", "sepia-light", "forest-dark", "cinnabar", "inkpurple", "kraft"].includes(theme)
      ) {
        // OAuth Charts
        await page.getByRole("tab", { name: "图表", exact: true }).click();
        await page.getByTestId("oauth-token-activity").waitFor();
        await page
          .getByTestId("oauth-model-usage")
          .locator("svg.recharts-surface")
          .first()
          .waitFor();
        await page
          .getByRole("heading", { name: "OAuth 用量概览", exact: true })
          .scrollIntoViewIfNeeded();
        await page.screenshot({ path: `.tmp/usage-themes/oauth-charts-${theme}.png` });

        // OAuth Statistics
        await page.getByRole("tab", { name: "统计", exact: true }).click();
        await page.getByTestId("oauth-usage-summary").waitFor();
        assert.equal(await page.getByTestId("oauth-usage-summary").locator("dt").count(), 13);
        await page.getByTestId("oauth-lifetime-summary").scrollIntoViewIfNeeded();
        await page.screenshot({ path: `.tmp/usage-themes/oauth-stats-${theme}.png` });

        // OAuth Requests & Quotas (quotas precede recent requests)
        await page.getByRole("tab", { name: "请求与额度", exact: true }).click();
        await page.getByTestId("quota-11111111-1111-4111-8111-111111111111").waitFor();
        const order = await page.evaluate(() => {
          const quota = document.querySelector(
            '[data-testid="quota-11111111-1111-4111-8111-111111111111"]',
          );
          const requests = document.querySelector('section[aria-label="最近请求"]');
          return Boolean(
            quota &&
            requests &&
            quota.compareDocumentPosition(requests) & Node.DOCUMENT_POSITION_FOLLOWING,
          );
        });
        assert.equal(order, true, "quotas must appear before recent requests");
        await page
          .getByRole("heading", { name: "当前账号额度", exact: true })
          .scrollIntoViewIfNeeded();
        await page.screenshot({ path: `.tmp/usage-themes/oauth-quotas-${theme}.png` });
      }
    }

    // 八套主题的图表主色与热力图峰值色须跟随主题独立校准，不能退化为单一默认色。
    assert.ok(new Set(chartPrimaryByTheme.values()).size >= 7);
    assert.ok(new Set(heatmapPeakByTheme.values()).size >= 7);

    // 验证重构后的 API 用量在深色与牛皮纸/远山绿主题下的完整图表与布局。
    await page.getByRole("button", { name: "API 用量", exact: true }).click();
    await page.getByTestId("api-usage-panel").waitFor();
    await page.getByTestId("api-usage-panel").locator("svg.recharts-surface").first().waitFor();
    for (const theme of ["zai-dark", "zai-light", "kraft", "forest-dark"]) {
      await page.evaluate(async (next) => {
        window.__analytics.setTheme(next);
        await Promise.all(
          document.getAnimations().map((animation) => animation.finished.catch(() => {})),
        );
      }, theme);
      await page.getByTestId("api-usage-panel").scrollIntoViewIfNeeded();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
        `API desktop ${theme} overflow`,
      );
      await page.screenshot({ path: `.tmp/usage-themes/api-desktop-${theme}.png` });
    }

    // 手机 390px + 20px 大字号检查热力图格子宽度与零横向溢出。
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--ui-font-size", "20px");
      window.__analytics.setTheme("kraft");
    });
    const apiCellWidth = await page
      .getByTestId("api-usage-panel")
      .locator(".aspect-square")
      .first()
      .evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(apiCellWidth >= 3.5, `mobile API heatmap cell too narrow: ${apiCellWidth}`);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      "mobile API 20px overflow",
    );
    await page.screenshot({ path: ".tmp/usage-themes/api-mobile-kraft.png" });

    await page.getByRole("button", { name: "OAuth 用量", exact: true }).click();
    await page.getByTestId("oauth-token-activity").waitFor();
    const oauthCellWidth = await page
      .getByTestId("oauth-token-activity")
      .locator(".aspect-square")
      .first()
      .evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(oauthCellWidth >= 3.5, `mobile OAuth heatmap cell too narrow: ${oauthCellWidth}`);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      "mobile OAuth 20px overflow",
    );
  },
);
