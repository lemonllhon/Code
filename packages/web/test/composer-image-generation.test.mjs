import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("普通会话选择生图模型并提交本轮正文", { timeout: 120_000 }, async (t) => {
  const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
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
    } catch (error) {
      throw new Error([error.message, ...errors, diagnostics().slice(-4000)].join("\n"), {
        cause: error,
      });
    } finally {
      await page.close();
    }
  }
});
