import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const artifacts = fileURLToPath(
  new URL("../../../.lcode/unified-model-thought-picker/", import.meta.url),
);

test(
  "Composer 供应商与思考级别合一组件：单触发器、同弹层选档/切模型、单档/无档与快捷键",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    await mkdir(artifacts, { recursive: true });
    const origin = `http://127.0.0.1:${port}`;

    await t.test(
      "桌面端合一弹层同时呈现供应商、思考滑块与管理模型，拖动/键盘不关闭弹层",
      async () => {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.goto(
            `${origin}/test/fixtures/conversation-send.html?remoteProviders=1&thoughtLevels=disabled,low,medium,high,ultra&initialThought=high`,
            { timeout: 60_000 },
          );
          await page.evaluate(() => {
            document.documentElement.className = "theme-sepia-light";
          });
          // 工具条仅保留单个合一触发按钮，不再并排渲染独立思考按钮。
          assert.equal(
            await page.locator('button[data-testid="chat-model-select-trigger"]').count(),
            1,
          );
          assert.equal(
            await page.locator('button[data-testid="chat-thought-level-select-trigger"]').count(),
            0,
          );
          assert.equal(
            await page
              .locator(
                '[data-testid="chat-model-select-trigger"] [data-testid="chat-thought-level-select-trigger"]',
              )
              .count(),
            1,
          );

          const trigger = page.getByTestId("chat-model-select-trigger");
          await trigger.click();
          const menu = page.locator('[data-slot="dropdown-menu-content"]');
          await menu.waitFor();
          await menu.evaluate((el) =>
            Promise.allSettled(el.getAnimations().map((animation) => animation.finished)),
          );

          // 同一弹层内依次包含 6 个供应商、嵌入式思考滑块与「管理模型」。
          assert.equal(await menu.locator("[data-model-provider-key]").count(), 6);
          const sliderPanel = menu.getByTestId("chat-thought-level-slider-panel");
          await sliderPanel.waitFor();
          const manageModels = menu.locator('[data-model-footer-action="manage-models"]');
          await manageModels.waitFor();
          const [lastProviderBox, sliderPanelBox, manageBox] = await Promise.all([
            menu.locator("[data-model-provider-key]").last().boundingBox(),
            sliderPanel.boundingBox(),
            manageModels.boundingBox(),
          ]);
          assert.ok(lastProviderBox && sliderPanelBox && manageBox);
          assert.ok(lastProviderBox.y + lastProviderBox.height <= sliderPanelBox.y + 1);
          assert.ok(sliderPanelBox.y + sliderPanelBox.height <= manageBox.y + 1);

          await page.screenshot({ path: `${artifacts}/desktop-sepia-unified.png` });

          // 指针拖动滑块跨档更新草稿，同时保持合一弹层打开。
          const slider = sliderPanel.getByRole("slider", { name: "思考级别" });
          const track = await sliderPanel.locator(".thought-level-track").boundingBox();
          assert.ok(track);
          await page.mouse.move(track.x + track.width * 0.75, track.y + track.height / 2);
          await page.mouse.down();
          await page.mouse.move(track.x + track.width, track.y + track.height / 2);
          await page.mouse.up();
          await page.waitForFunction(
            () =>
              document.querySelector("[data-thought-levels]")?.getAttribute("data-thought") ===
              "ultra",
          );
          assert.equal(await menu.isVisible(), true);
          assert.equal(
            await page
              .getByTestId("chat-thought-level-select-trigger")
              .getAttribute("data-thought-peak"),
            "true",
          );

          // 键盘方向键与 Home/End 在 DropdownMenu 内由滑块消费，不丢焦点也不关闭弹层。
          await slider.focus();
          await slider.press("Home");
          await page.waitForFunction(
            () =>
              document.querySelector("[data-thought-levels]")?.getAttribute("data-thought") ===
              "disabled",
          );
          await slider.press("ArrowRight");
          await page.waitForFunction(
            () =>
              document.querySelector("[data-thought-levels]")?.getAttribute("data-thought") ===
              "low",
          );
          assert.equal(
            await slider.evaluate((el) => el === document.activeElement),
            true,
            "slider must retain keyboard focus inside DropdownMenu",
          );
          assert.equal(await menu.isVisible(), true);

          // Escape 关闭合一弹层并把焦点还给输入框。
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "detached" });
          await page.waitForFunction(
            () =>
              document.activeElement ===
              document.querySelector('[data-testid="v4-composer-input"]'),
          );

          // Ctrl+T 直接循环档位，Ctrl+M 打开合一弹层。
          await page.keyboard.press("Control+t");
          await page.waitForFunction(
            () =>
              document.querySelector("[data-thought-levels]")?.getAttribute("data-thought") ===
              "medium",
          );
          await page.keyboard.press("Control+m");
          await menu.waitFor();
          await menu.getByTestId("chat-thought-level-slider-panel").waitFor();

          // 在同一弹层中切换供应商模型会立即提交并关闭弹层。
          const targetGroup = menu.locator("[data-model-provider-key]", {
            hasText: /^WorkBuddy$/u,
          });
          await targetGroup.click();
          await targetGroup.press("ArrowRight");
          await page
            .getByTestId(
              `chat-model-select-item-custom:${encodeURIComponent("oauth:workbuddy")}:demo`,
            )
            .click();
          await menu.waitFor({ state: "detached" });
          assert.equal(
            await page.getByTestId("v4-model-config").getAttribute("data-provider"),
            "oauth:workbuddy",
          );

          // 暗夜黑主题截图复核。
          await page.evaluate(() => {
            document.documentElement.className = "dark theme-zai-dark";
          });
          await trigger.click();
          await menu.waitFor();
          await menu.evaluate((el) =>
            Promise.allSettled(el.getAnimations().map((animation) => animation.finished)),
          );
          await page.screenshot({ path: `${artifacts}/desktop-dark-unified.png` });
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      },
    );

    await t.test("单档模型静态展示、无思考档模型隐藏思考区", async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      try {
        await page.goto(
          `${origin}/test/fixtures/conversation-send.html?thoughtLevels=enabled&initialThought=enabled`,
          { timeout: 60_000 },
        );
        assert.equal(
          await page
            .getByTestId("chat-thought-level-select-trigger")
            .getAttribute("data-thought-level-fixed"),
          "true",
        );
        await page.getByTestId("chat-model-select-trigger").click();
        const panel = page.getByTestId("chat-thought-level-slider-panel");
        await panel.waitFor();
        assert.equal(await panel.getAttribute("data-thought-level-fixed"), "true");
        assert.equal(await panel.getByRole("slider").count(), 0);
        await page.keyboard.press("Escape");

        await page.goto(`${origin}/test/fixtures/conversation-send.html?thoughtLevels=`, {
          timeout: 60_000,
        });
        assert.equal(await page.getByTestId("chat-thought-level-select-trigger").count(), 0);
        await page.getByTestId("chat-model-select-trigger").click();
        await page.locator('[data-slot="dropdown-menu-content"]').waitFor();
        assert.equal(await page.getByTestId("chat-thought-level-slider-panel").count(), 0);
      } finally {
        await page.close();
      }
    });

    await t.test("390px/320px 手机触摸选档无溢出，关闭不弹出输入框键盘", async () => {
      for (const [width, english] of [
        [390, false],
        [320, true],
      ]) {
        const context = await browser.newContext({
          viewport: { width, height: 760 },
          isMobile: true,
          hasTouch: true,
        });
        const page = await context.newPage();
        try {
          const query = new URLSearchParams({
            remoteProviders: "1",
            thoughtLevels: "disabled,low,medium,high,xhigh",
            initialThought: "low",
          });
          if (english) query.set("english", "1");
          await page.goto(`${origin}/test/fixtures/conversation-send.html?${query}`, {
            timeout: 60_000,
          });
          if (english) {
            await page.evaluate(() =>
              document.documentElement.style.setProperty("--ui-font-size", "20px"),
            );
          }
          await page.getByTestId("chat-model-select-trigger").tap();
          const menu = page.locator('[data-slot="dropdown-menu-content"]');
          await menu.waitFor();
          await menu.evaluate((el) =>
            Promise.allSettled(el.getAnimations().map((animation) => animation.finished)),
          );
          const menuBox = await menu.boundingBox();
          assert.ok(menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= width);
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
          );
          await page.screenshot({ path: `${artifacts}/mobile-${width}.png` });

          const track = await menu.locator(".thought-level-track").boundingBox();
          assert.ok(track);
          const client = await context.newCDPSession(page);
          await client.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [{ x: track.x + track.width * 0.25, y: track.y + track.height / 2 }],
          });
          await client.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: track.x + track.width, y: track.y + track.height / 2 }],
          });
          await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await page.waitForFunction(
            () =>
              document.querySelector("[data-thought-levels]")?.getAttribute("data-thought") ===
              "xhigh",
          );
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "detached" });
          assert.equal(
            await page.evaluate(
              () =>
                document.activeElement ===
                document.querySelector('[data-testid="v4-composer-input"]'),
            ),
            false,
          );
        } finally {
          await context.close();
        }
      }
    });
  },
);
