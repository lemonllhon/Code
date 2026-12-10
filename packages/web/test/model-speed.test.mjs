import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("主会话速度回退同步真实草稿与下一次提交", { timeout: 90_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const [width, compatibility] of [
    [1280, false],
    [390, false],
    [1280, true],
    [390, true],
  ]) {
    await t.test(`${width}px ${compatibility ? "默认" : "标准"}`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?permissionSwitch&existing${compatibility ? "&oauthCompatibility" : ""}`,
        );
        const speed = page.getByTestId("chat-model-speed-trigger");
        await speed.waitFor();
        assert.match(await speed.getAttribute("aria-label"), /快速|Fast/);
        await page.evaluate(() => __permissions.speedFallback("other-model", "other"));
        assert.match(await speed.getAttribute("aria-label"), /快速|Fast/);
        await page.evaluate(() => __permissions.speedFallback("fallback"));
        await page
          .getByRole("combobox", { name: compatibility ? /默认|Default/ : /标准|Standard/ })
          .waitFor();
        await page.getByTestId("v4-composer-input").fill("default speed");
        await page.getByTestId("v4-composer-send").click();
        await page.waitForFunction(() => __permissions.sends.length === 1);
        assert.deepEqual(await page.evaluate(() => __permissions.sends[0].modelSelection.options), {
          reasoningLevel: "high",
          speed: compatibility ? "default" : "standard",
        });
        await speed.click();
        await page.getByTestId("chat-model-speed-fast").click();
        await page.evaluate(() => __permissions.speedFallback("fallback"));
        await page.getByTestId("v4-composer-input").fill("manual speed");
        await page.getByTestId("v4-composer-send").click();
        await page.waitForFunction(() => __permissions.sends.length === 2);
        assert.equal(
          await page.evaluate(() => __permissions.sends[1].modelSelection.options.speed),
          "fast",
        );
      } finally {
        await page.close();
      }
    });
  }
});

test("会话模型配置：速度菜单、思考滑块与冻结提交", { timeout: 180_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 390]) {
    for (const existing of [false, true]) {
      for (const standardOnly of [false, true]) {
        await t.test(
          `${width}px ${existing ? "已有会话" : "新会话"} ${standardOnly ? "仅标准" : "快速可选"}`,
          async () => {
            const page = await browser.newPage({ viewport: { width, height: 800 } });
            try {
              const query = new URLSearchParams();
              if (existing) query.set("existing", "");
              if (standardOnly) query.set("standardOnly", "");
              await page.goto(
                `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?${query}`,
              );
              await page.getByTestId("v4-composer-input").waitFor();
              await page.getByTestId("chat-model-speed-trigger").click();
              const standard = page.getByTestId("chat-model-speed-standard");
              await standard.waitFor();
              assert.equal(
                await page.getByTestId("chat-model-speed-fast").count(),
                standardOnly ? 0 : 1,
              );
              if (standardOnly) {
                // 单档已选中，验证菜单后用键盘关闭，避免启动期还焦时重复点选相同值。
                await page.keyboard.press("Escape");
                await standard.waitFor({ state: "detached" });
              } else await standard.click();
              const editor = page.getByTestId("v4-composer-input");
              await editor.fill("speed regression");
              await page.waitForFunction(
                () => !document.querySelector('[data-testid="v4-composer-send"]')?.disabled,
              );
              await page.getByTestId("v4-composer-send").click();
              await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
              const [call] = await page.evaluate(() => globalThis.__sendFixture.calls);
              assert.deepEqual(call.options.submission.modelSelection.options, {
                reasoningLevel: "high",
                speed: "standard",
              });
            } finally {
              await page.close();
            }
          },
        );
      }
    }
  }

  for (const width of [1280, 390]) {
    for (const noSpeed of [false, true]) {
      await t.test(`${width}px OAuth ${noSpeed ? "无速度能力" : "原始服务档位"}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 800 } });
        try {
          const query = noSpeed ? "noSpeed" : "oauthTiers";
          await page.goto(`http://127.0.0.1:${port}/test/fixtures/conversation-send.html?${query}`);
          await page
            .locator(`[data-speed-options="${noSpeed ? "" : "default,priority"}"]`)
            .waitFor({ state: "attached" });
          if (noSpeed) {
            const trigger = page.getByTestId("chat-model-speed-trigger");
            assert.match(await trigger.getAttribute("aria-label"), /默认|Default/);
            await trigger.click();
            await page.getByRole("option", { name: "默认", exact: true }).waitFor();
            assert.equal(await page.getByRole("option").count(), 1);
            await page.keyboard.press("Escape");
          } else {
            const trigger = page.getByTestId("chat-model-speed-trigger");
            assert.match(await trigger.getAttribute("aria-label"), /快速|Fast/);
            await trigger.click();
            await page.getByTestId("chat-model-speed-default").click();
          }
          await page.getByTestId("v4-composer-input").fill("OAuth speed capability");
          await page.waitForFunction(
            () => !document.querySelector('[data-testid="v4-composer-send"]')?.disabled,
          );
          await page.getByTestId("v4-composer-send").click();
          await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
          assert.deepEqual(
            (await page.evaluate(() => globalThis.__sendFixture.calls[0])).options.submission
              .modelSelection.options,
            { reasoningLevel: "high", ...(noSpeed ? {} : { speed: "default" }) },
          );
        } finally {
          await page.close();
        }
      });
    }
  }

  for (const width of [1280, 390]) {
    for (const [capability, expected] of [
      ["standardOnly", "standard"],
      ["noSpeed", undefined],
      ["oauthTiers", "default"],
    ]) {
      await t.test(`${width}px 旧会话失效速度按 ${capability} 正常发送`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 800 } });
        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?existing&${capability}&initialSpeed=removed`,
          );
          await page
            .locator(`[data-testid="v4-model-config"][data-speed="${expected ?? ""}"]`)
            .waitFor({ state: "attached" });
          const trigger = page.getByTestId("chat-model-speed-trigger");
          await trigger.waitFor();
          if (!expected) assert.match(await trigger.getAttribute("aria-label"), /默认|Default/);
          await page.getByTestId("v4-composer-input").fill("normal default speed");
          await page.waitForFunction(
            () => !document.querySelector('[data-testid="v4-composer-send"]')?.disabled,
          );
          await page.getByTestId("v4-composer-send").click();
          await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
          assert.deepEqual(
            (await page.evaluate(() => globalThis.__sendFixture.calls[0])).options.submission
              .modelSelection.options,
            { reasoningLevel: "high", ...(expected ? { speed: expected } : {}) },
          );
        } finally {
          await page.close();
        }
      });
    }
  }

  for (const [width, english] of [
    [1280, false],
    [390, false],
    [320, true],
  ]) {
    await t.test(`${width}px 思考滑块无档位按钮和操作提示，轨道和键盘选档仍可提交`, async () => {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        isMobile: width < 1280,
        hasTouch: width < 1280,
      });
      const page = await context.newPage();
      try {
        const query = new URLSearchParams({ thoughtLevels: "default,low,medium,high,xhigh" });
        if (english) query.set("english", "");
        await page.goto(`http://127.0.0.1:${port}/test/fixtures/conversation-send.html?${query}`);
        if (english) {
          await page.evaluate(() =>
            document.documentElement.style.setProperty("--ui-font-size", "20px"),
          );
        }
        await page.getByTestId("chat-thought-level-select-trigger").click();
        const panel = page.getByTestId("chat-thought-level-slider-panel");
        await panel.waitFor();
        await panel.evaluate((element) =>
          Promise.all(element.getAnimations().map((animation) => animation.finished)),
        );
        assert.equal(await panel.getByRole("button").count(), 0);
        assert.equal(
          await panel
            .getByText(
              english ? "Drag, click or use arrow keys to adjust" : "拖动、点击或用方向键调整",
              { exact: true },
            )
            .count(),
          0,
        );
        const title = english ? "Thought level" : "思考级别";
        assert.equal(await panel.getByText(title, { exact: true }).count(), 1);
        const slider = page.getByRole("slider", { name: title });
        const selected = (value) =>
          page.waitForFunction((expected) => {
            const label = document.querySelector("[data-thought-level-current-label]");
            // 滚动标签在退场完成前保留旧新文字，等待实际呈现收敛。
            return (
              document.querySelector("[data-thought-levels]")?.getAttribute("data-thought") ===
                expected &&
              label?.innerText ===
                label?.querySelector("[data-toolbar-label-root]")?.getAttribute("title")
            );
          }, value);
        const track = await page.locator(".thought-level-track").boundingBox();
        assert.ok(track);
        const point = { x: track.x + track.width / 4, y: track.y + track.height / 2 };
        if (width < 1280) await page.touchscreen.tap(point.x, point.y);
        else await page.mouse.click(point.x, point.y);
        await selected("low");
        assert.equal(await slider.getAttribute("aria-valuetext"), english ? "Low" : "低");
        assert.equal(
          await panel.locator("[data-thought-level-current-label]").innerText(),
          english ? "Low" : "低",
        );
        await slider.press("End");
        await selected("xhigh");
        const artifacts = fileURLToPath(
          new URL("../../../.lcode/thought-slider/", import.meta.url),
        );
        await mkdir(artifacts, { recursive: true });
        await panel.screenshot({ path: `${artifacts}/labels-removed-${width}.png` });
        assert.equal(
          await panel.evaluate((element) => element.scrollWidth <= element.clientWidth),
          true,
        );
        const bounds = await panel.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
        await slider.press("Home");
        await selected("default");
        await slider.press("ArrowRight");
        await selected("low");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        await page.getByTestId("v4-composer-input").fill("thought slider labels regression");
        await page.waitForFunction(
          () => !document.querySelector('[data-testid="v4-composer-send"]')?.disabled,
        );
        await page.getByTestId("v4-composer-send").click();
        await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
        const [call] = await page.evaluate(() => globalThis.__sendFixture.calls);
        assert.deepEqual(call.options.submission.modelSelection.options, {
          reasoningLevel: "low",
          speed: "fast",
        });
      } finally {
        await context.close();
      }
    });
  }
});

test("目录未声明快速能力的账号模型在新建和已有会话可手动选快速", { timeout: 90_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const [width, existing, english] of [
    [1280, false, false],
    [390, false, true],
    [1280, true, true],
    [390, true, false],
  ]) {
    await t.test(`${width}px ${existing ? "已有会话" : "新会话"}`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      try {
        const query = new URLSearchParams({ oauthCompatibility: "" });
        if (existing) query.set("existing", "");
        if (english) query.set("english", "");
        await page.goto(`http://127.0.0.1:${port}/test/fixtures/conversation-send.html?${query}`);
        await page
          .locator('[data-testid="v4-model-config"][data-speed="default"]')
          .waitFor({ state: "attached" });
        await page.getByTestId("chat-model-speed-trigger").click();
        await page
          .getByRole("option", { name: english ? "Default" : "默认", exact: true })
          .waitFor();
        await page.getByRole("option", { name: english ? "Fast" : "快速", exact: true }).click();
        await page.getByTestId("v4-composer-input").fill("opt in to fast");
        await page.getByTestId("v4-composer-send").click();
        await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
        assert.deepEqual(
          (await page.evaluate(() => globalThis.__sendFixture.calls[0])).options.submission
            .modelSelection.options,
          { reasoningLevel: "high", speed: "fast" },
        );
      } finally {
        await page.close();
      }
    });
  }
});

test("同步为已有与新增模型保存目录速度，重载后会话可以选择极速", { timeout: 90_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 390]) {
    await t.test(`${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      try {
        const base = `http://127.0.0.1:${port}/test/fixtures`;
        await page.goto(`${base}/model-provider-settings.html?catalogSpeed`);
        await page.getByRole("button", { name: "同步模型", exact: true }).click();
        const dialog = page.getByTestId("model-provider-sync-models-dialog");
        await dialog.getByText("remote-a", { exact: true }).waitFor();
        await dialog.getByRole("button", { name: /检测并添加/ }).click();
        const configuration = page.getByTestId("fixture-configuration");
        const readSpeeds = async () =>
          Object.fromEntries(
            JSON.parse(await configuration.textContent()).models.map(({ id, speed }) => [
              id,
              speed,
            ]),
          );
        await page.waitForFunction(() => {
          const data = document.querySelector('[data-testid="fixture-configuration"]')?.textContent;
          return (
            data &&
            ["remote-a", "builtin-a"].every((id) =>
              JSON.parse(data)
                .models.find((model) => model.id === id)
                ?.speed?.includes("ultrafast"),
            )
          );
        });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await page.getByRole("button", { name: "Reload configuration", exact: true }).click();
        await page.waitForFunction(() =>
          document.querySelector('[data-testid="fixture-log"]')?.textContent.includes("reload"),
        );
        const available = await readSpeeds();
        assert.deepEqual(available["builtin-a"], ["default", "ultrafast"]);
        assert.deepEqual(available["remote-a"], ["default", "fast", "ultrafast"]);
        await page.goto(
          `${base}/conversation-send.html?existing&initialSpeed=default&catalogSpeeds=${available["remote-a"].join(",")}`,
        );
        const trigger = page.getByTestId("chat-model-speed-trigger");
        await trigger.click();
        await page.getByRole("option", { name: "快速", exact: true }).waitFor();
        await page.getByRole("option", { name: "极速", exact: true }).click();
        await page.getByTestId("v4-composer-input").fill("catalog speed");
        await page.getByTestId("v4-composer-send").click();
        await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
        assert.deepEqual(
          await page.evaluate(
            () => globalThis.__sendFixture.calls[0].options.submission.modelSelection.options,
          ),
          { reasoningLevel: "high", speed: "ultrafast" },
        );
      } finally {
        await page.close();
      }
    });
  }
});
