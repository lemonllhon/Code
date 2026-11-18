import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "retired Antigravity history remains readable without a current account or quota request",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/usage-analytics.html?scenario=retired-provider`,
    );
    await page.getByRole("combobox", { name: "供应商", exact: true }).click();
    await page.getByRole("option", { name: "oauth:antigravity", exact: true }).click();
    await page.waitForFunction(() => window.__analytics.last?.providerId === "oauth:antigravity");
    await page.getByRole("combobox", { name: "账号", exact: true }).click();
    await page.getByRole("option", { name: /已移除账号 · 44444444/ }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "统计", exact: true }).click();
    await page
      .getByTestId("oauth-lifetime-summary")
      .getByText("未知", { exact: true })
      .first()
      .waitFor();
    assert.equal(await page.getByTestId("quota-44444444-4444-4444-8444-444444444444").count(), 0);
    assert.equal(
      await page.evaluate(() =>
        window.__analytics.quotaCalls.some(
          (call) => call.id === "44444444-4444-4444-8444-444444444444",
        ),
      ),
      false,
    );
    assert.deepEqual(errors, []);
  },
);
