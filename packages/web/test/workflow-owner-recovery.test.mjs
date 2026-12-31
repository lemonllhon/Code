import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("执行权暂不可用时保留历史，点击重试恢复发送", { timeout: 120_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
        { waitUntil: "domcontentloaded", timeout: 30_000 },
      );
      const retry = page.getByRole("button", { name: "重试恢复执行", exact: true });
      const history = page.getByText("Saved session message", { exact: true });
      await retry.waitFor();
      await history.waitFor();
      assert.ok(
        await retry.evaluate((button) => {
          const { left, top, width, height } = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        }),
        "状态面板不能遮住恢复按钮",
      );
      assert.equal(await page.getByTestId("v4-composer-send").isDisabled(), true);
      assert.deepEqual(await page.evaluate(() => window.__ownerRecovery.requests), [false]);
      await retry.click();
      await retry.waitFor({ state: "detached" });
      await history.waitFor();
      assert.match(await page.getByTestId("v4-composer-input").innerText(), /Existing draft/);
      await page.getByTestId("v4-composer-send").click();
      await page.waitForFunction(() =>
        window.__ownerRecovery.commands.some(
          (command) => command.type === "sendText" && command.payload.text === "Existing draft",
        ),
      );
      assert.deepEqual(await page.evaluate(() => window.__ownerRecovery.requests), [false, true]);
      assert.deepEqual(errors, []);
    } catch (error) {
      if (errors.length) throw new Error(errors.join("\n"), { cause: error });
      throw error;
    } finally {
      await page.close();
    }
  }
});
