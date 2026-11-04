import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "media recovery question accepts description, explicit text-only choice and cancellation on desktop/mobile",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const [width, locale] of [
      [1280, "zh-CN"],
      [390, "en-US"],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      for (const action of ["description", "continue", "stop", "cancel", "empty"]) {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/wallet-media-recovery.html?locale=${locale}`,
          { timeout: 60000 },
        );
        const card = page.locator("[data-elicitation-dialog-card]");
        await card.waitFor();
        if (action === "description") {
          await page.getByRole("textbox").fill("The screenshot shows a red confirmation button.");
          await mkdir(".tmp/wallet-media-recovery-ui", { recursive: true });
          await page.screenshot({
            path: `.tmp/wallet-media-recovery-ui/${width}-${locale}.png`,
            fullPage: true,
          });
        }
        if (action === "continue" || action === "stop") {
          const name =
            action === "continue"
              ? locale === "zh-CN"
                ? "仅用已有文字继续"
                : "Continue with existing text"
              : locale === "zh-CN"
                ? "停止检查配置"
                : "Stop and check configuration";
          await page.getByRole("option", { name: new RegExp(name) }).click();
        }
        if (action === "cancel") {
          await card.focus();
          await page.keyboard.press("Escape");
        } else
          await page
            .getByRole("button", { name: locale === "zh-CN" ? "提交" : "Submit", exact: true })
            .click();
        await page.waitForFunction(
          () => document.querySelector('[data-testid="answer"]').textContent !== "null",
        );
        const answer = JSON.parse(await page.getByTestId("answer").textContent());
        assert.equal(answer.action, action === "cancel" ? "decline" : "accept");
        if (action === "description")
          assert.match(JSON.stringify(answer.content), /red confirmation button/);
        if (action === "empty")
          assert.doesNotMatch(
            JSON.stringify(answer.content),
            /Continue with existing text|仅用已有文字继续/,
          );
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
