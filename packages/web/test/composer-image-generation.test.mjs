import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("普通会话选择生图模型并提交本轮正文", { timeout: 120_000 }, async (t) => {
  const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      reducedMotion: width === 390 ? "reduce" : "no-preference",
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(15_000);
    page.setDefaultNavigationTimeout(60_000);
    try {
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?existing&imageGeneration`,
      );
      await page.getByTestId("chat-model-select-trigger").click();
      const group = page.locator("[data-model-provider-key]").filter({ hasText: "Fixture" });
      await group.click();
      await group.press("ArrowRight");
      await page.getByRole("menuitemradio", { name: "生图 · gpt-image-2" }).click();
      await page.getByTestId("v4-composer-input").fill("画一只小狗");
      await page.getByTestId("v4-composer-send").click();
      await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
      const selection = await page.evaluate(
        () => globalThis.__sendFixture.calls[0].options.submission.modelSelection,
      );
      assert.equal(selection.providerId, "custom");
      assert.equal(selection.modelId, "gpt-image-2");
      await page.evaluate(() => globalThis.__sendFixture.activity("running"));
      const waiting = page.locator('[data-generated-image-placeholder="generating"]');
      await waiting.waitFor();
      await page.evaluate(() => globalThis.__sendFixture.activity("completedInterrupted"));
      await waiting.waitFor({ state: "detached" });
      await page.evaluate(() => globalThis.__sendFixture.activity("running"));
      await waiting.waitFor();
      const grid = waiting.locator("svg");
      const status = waiting.getByText("正在生成图片", { exact: true });
      await grid.waitFor({ state: width === 390 ? "hidden" : "visible" });
      await status.waitFor({ state: width === 390 ? "visible" : "hidden" });
      const cells = await grid.locator("rect").evaluateAll((elements) =>
        elements.slice(0, 2).map((cell) => {
          const { animationName, animationDelay } = getComputedStyle(cell);
          return { animationName, animationDelay };
        }),
      );
      assert.equal(cells[0].animationName, width === 390 ? "none" : "generated-image-cell");
      if (width === 1280) assert.notEqual(cells[0].animationDelay, cells[1].animationDelay);
      const waitingWidth = (await waiting.boundingBox()).width;
      await page.evaluate(() => globalThis.__sendFixture.publishGeneratedImage());
      await waiting.waitFor({ state: "detached" });
      await page.locator("[data-markdown-image]").waitFor();
      const finalWidth = (await page.locator("[data-markdown-image-trigger]").boundingBox()).width;
      assert.ok(
        Math.abs(finalWidth - waitingWidth) <= 1,
        `preview width ${waitingWidth} → ${finalWidth}`,
      );
      const mosaic = page.locator("[data-generated-image-mosaic]");
      assert.equal(await mosaic.getAttribute("data-generated-image-mosaic"), "ready");
      if (width === 1280) {
        assert.deepEqual(
          await mosaic.evaluate((canvas) =>
            Array.from(canvas.getContext("2d").getImageData(0, 0, 1, 1).data),
          ),
          [200, 100, 40, 255],
        );
        await page.waitForFunction(
          () =>
            getComputedStyle(document.querySelector("[data-generated-image-mosaic]")).opacity ===
            "0",
        );
      }
      assert.equal(
        await mosaic.evaluate((element) => getComputedStyle(element).display === "none"),
        width === 390,
      );
      await page.evaluate(() => {
        globalThis.__sendFixture.activity("completedSuccess");
        globalThis.__sendFixture.selectSession("history-session");
      });
      await page.getByTestId("session-list").getByText("history-session").waitFor();
      await page.locator("[data-markdown-image]").waitFor();
      assert.equal(
        await page
          .locator("[data-generated-image-placeholder], [data-generated-image-mosaic]")
          .count(),
        0,
      );
    } catch (error) {
      throw new Error([error.message, ...errors, diagnostics().slice(-4000)].join("\n"), {
        cause: error,
      });
    } finally {
      await page.close();
    }
  }
});
