import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function openInlineEditForRow(page, rowId, errors = []) {
  const row = page.getByTestId(`v4-row-${rowId}`);
  await row.waitFor().catch(async (error) => {
    throw new Error(
      `${error.message}\npageErrors=${JSON.stringify(errors)}\nbody=${await page.locator("body").innerText()}`,
    );
  });
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await page.getByTestId(`v4-edit-${rowId}`).click();
  const input = page.getByTestId(`v4-edit-input-${rowId}`);
  await input.waitFor();
  return { row, input, form: input.locator("xpath=ancestor::form[1]") };
}

test(
  "行内重编辑方案 A：紧凑自适应高度、统一 28px 操作栏、多主题与移动端无溢出",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const artifactDir = process.env.LCODE_TEST_ARTIFACT_DIR;

    await t.test("桌面端：紧凑卡片、28px 基线、主题切换对比度与编辑闭环", async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.stack || error.message));
      page.setDefaultTimeout(15_000);

      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/prompt-trigger-panel-placement.html?turns=1`,
          { timeout: 60_000 },
        );
        await page.evaluate(() => {
          document.documentElement.className = "theme-kraft";
        });

        const { input, form } = await openInlineEditForRow(page, 3, errors);
        const shell = form.locator(".chat-prompt-shell");
        assert.equal(await shell.getAttribute("data-composer-presentation"), "inline-edit");

        // 1. 单行消息不再被旧 min-h-32 (128px) 撑出大块空白，多行输入平滑增高
        const singleLineRect = await shell.boundingBox();
        assert.ok(singleLineRect, "编辑卡片应可见");
        assert.ok(
          singleLineRect.height < 105,
          `单行行内编辑卡片应紧凑而非旧 min-h-32 高度: height=${singleLineRect.height}`,
        );

        // 2. 左右工具条全部按钮统一 28px 视觉基线与中心对齐，取消键为可读文案，回滚键无生硬线框
        const addButton = form.locator('[data-composer-control="add"]');
        const cancelButton = page.getByTestId("v4-edit-cancel-3");
        const rewindButton = page.getByTestId("v4-edit-rewind-workspace-3");
        const submitButton = page.getByTestId("v4-edit-submit-3");

        assert.equal((await cancelButton.innerText()).trim(), "取消");

        const toolbarMetrics = await Promise.all(
          [addButton, cancelButton, rewindButton, submitButton].map((locator) =>
            locator.evaluate((el) => {
              const rect = el.getBoundingClientRect();
              const style = getComputedStyle(el);
              return {
                height: rect.height,
                centerY: rect.top + rect.height / 2,
                borderTopColor: style.borderTopColor,
              };
            }),
          ),
        );

        for (const [index, metric] of toolbarMetrics.entries()) {
          assert.ok(
            metric.height >= 27 && metric.height <= 29,
            `第 ${index} 个按钮应保持 28px 基线: ${JSON.stringify(metric)}`,
          );
        }
        const centerYs = toolbarMetrics.map((m) => m.centerY);
        assert.ok(
          Math.max(...centerYs) - Math.min(...centerYs) <= 1.5,
          `底部操作栏按钮应水平对齐: centerYs=${JSON.stringify(centerYs)}`,
        );
        assert.equal(
          toolbarMetrics[2].borderTopColor,
          "rgba(0, 0, 0, 0)",
          `回滚按钮应为柔和微底色无边框: ${toolbarMetrics[2].borderTopColor}`,
        );

        // 3. 核对三大代表主题（素笺褐 / 草木灰 / 暗夜黑）表面、柔和边线与提交键对比度
        const measureThemePresentation = () =>
          shell.evaluate((shellEl) => {
            const submitEl = shellEl.querySelector('[data-testid="v4-edit-submit-3"]');
            const shellStyle = getComputedStyle(shellEl);
            const submitStyle = getComputedStyle(submitEl);
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 1;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            const rgba = (value) => {
              ctx.clearRect(0, 0, 1, 1);
              ctx.fillStyle = value;
              ctx.fillRect(0, 0, 1, 1);
              return [...ctx.getImageData(0, 0, 1, 1).data];
            };
            const luminance = (value) => {
              const [r, g, b] = rgba(value)
                .slice(0, 3)
                .map((c) => {
                  const s = c / 255;
                  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
                });
              return r * 0.2126 + g * 0.7152 + b * 0.0722;
            };
            const submitBgLum = luminance(submitStyle.backgroundColor);
            const submitFgLum = luminance(submitStyle.color);
            return {
              shellBg: shellStyle.backgroundColor,
              borderAlpha: rgba(shellStyle.borderTopColor)[3] / 255,
              boxShadow: shellStyle.boxShadow,
              submitContrast:
                (Math.max(submitBgLum, submitFgLum) + 0.05) /
                (Math.min(submitBgLum, submitFgLum) + 0.05),
            };
          });

        await input.focus();
        for (const [themeName, className] of [
          ["kraft", "theme-kraft"],
          ["zai-light", "theme-zai-light"],
          ["zai-dark", "dark theme-zai-dark"],
        ]) {
          await page.evaluate(async (nextClass) => {
            document.documentElement.className = nextClass;
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
            await Promise.all(
              document
                .getAnimations()
                .map((animation) => animation.finished.catch(() => undefined)),
            );
          }, className);
          const metrics = await measureThemePresentation();
          assert.ok(
            metrics.borderAlpha < 0.65,
            `${themeName} 聚焦边框应保持柔和而非高对比不透明硬框: ${JSON.stringify(metrics)}`,
          );
          assert.notEqual(metrics.boxShadow, "none", `${themeName} 应保留轻量卡片阴影与聚焦环`);
          assert.ok(
            metrics.submitContrast >= 4.5,
            `${themeName} 提交按钮图标对比度应 >= 4.5:1: ${JSON.stringify(metrics)}`,
          );
          if (artifactDir) {
            await mkdir(artifactDir, { recursive: true });
            await page.screenshot({
              path: join(artifactDir, `inline-edit-${themeName}.png`),
              clip: { x: 0, y: 48, width: 1280, height: 300 },
            });
          }
        }

        // 4. 多行平滑增高、英文切换与取消/提交真实闭环
        await page.evaluate(() => {
          document.documentElement.className = "theme-kraft";
        });
        await input.click();
        await page.keyboard.press("End");
        await page.keyboard.press("Shift+Enter");
        await page.keyboard.type("第二行补充说明");
        await page.keyboard.press("Shift+Enter");
        await page.keyboard.type("第三行补充说明");
        const multiLineRect = await shell.boundingBox();
        assert.ok(
          multiLineRect && multiLineRect.height > singleLineRect.height + 24,
          `多行内容应平滑撑高卡片: single=${singleLineRect.height}, multi=${multiLineRect?.height}`,
        );

        await page.getByRole("button", { name: "Switch language" }).click();
        assert.equal((await cancelButton.innerText()).trim(), "Cancel");

        await cancelButton.click();
        assert.equal(await shell.count(), 0, "点击文字取消按钮应退出行内编辑");

        const reopened = await openInlineEditForRow(page, 3, errors);
        await reopened.input.click();
        await page.keyboard.press("Control+A");
        await page.keyboard.type("更新后的用户消息");
        await page.getByTestId("v4-edit-submit-3").click();
        await page.getByTestId("v4-row-3").getByText("更新后的用户消息").waitFor();

        assert.deepEqual(
          errors,
          [],
          `unexpected page errors: ${errors.join("\n")}\n${diagnostics()}`,
        );
      } finally {
        await page.close();
      }
    });

    await t.test("移动端 390px / 320px：无横向溢出、单行按钮对齐、粗指针字号 >= 16px", async () => {
      for (const width of [390, 320]) {
        const mobileContext = await browser.newContext({
          viewport: { width, height: 800 },
          isMobile: true,
          hasTouch: true,
        });
        const mobilePage = await mobileContext.newPage();
        mobilePage.setDefaultTimeout(15_000);
        try {
          await mobilePage.goto(
            `http://127.0.0.1:${port}/test/fixtures/prompt-trigger-panel-placement.html?turns=1`,
            { timeout: 60_000 },
          );
          await mobilePage.evaluate(() => {
            document.documentElement.className = "theme-kraft";
          });
          await mobilePage.getByTestId("v4-edit-3").click();
          const mobileInput = mobilePage.getByTestId("v4-edit-input-3");
          await mobileInput.waitFor();
          const mobileShell = mobileInput.locator(
            "xpath=ancestor::div[contains(@class,'chat-prompt-shell')][1]",
          );
          const [overflow, fontSize, shellRect, cancelRect, submitRect] = await Promise.all([
            mobilePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
            mobileInput.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
            mobileShell.boundingBox(),
            mobilePage.getByTestId("v4-edit-cancel-3").boundingBox(),
            mobilePage.getByTestId("v4-edit-submit-3").boundingBox(),
          ]);
          assert.equal(overflow, false, `${width}px 移动端不得出现横向溢出`);
          assert.ok(fontSize >= 16, `${width}px 粗指针输入框字号应 >= 16px: got ${fontSize}`);
          assert.ok(shellRect && cancelRect && submitRect);
          assert.ok(
            submitRect.x + submitRect.width <= shellRect.x + shellRect.width + 1,
            `${width}px 提交按钮不得超出编辑卡片右边界`,
          );
          assert.ok(
            Math.abs(cancelRect.y - submitRect.y) <= 2,
            `${width}px 取消与提交按钮应保持单行对齐`,
          );
          if (artifactDir && width === 390) {
            await mkdir(artifactDir, { recursive: true });
            await mobilePage.screenshot({
              path: join(artifactDir, "inline-edit-mobile-390.png"),
              clip: { x: 0, y: 48, width: 390, height: 280 },
            });
          }
        } finally {
          await mobileContext.close();
        }
      }
    });
  },
);
