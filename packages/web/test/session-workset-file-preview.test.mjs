import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("工作集移除成员后活动链接使用工作树并提示失效链接", { timeout: 180_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 390]) {
    await t.test(String(width), async () => {
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      page.setDefaultTimeout(10_000);
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html?workset-preview&${width === 390 ? "worktree" : "local"}`,
        );
        await page.waitForFunction(() => window.__sideRecovery?.metrics().subscribeAttempts === 1);
        await page.getByText("A config", { exact: true }).click();
        await page.getByTestId("side-pane-execution-loading").waitFor();
        await page.evaluate(() => window.__sideRecovery.ready());
        await page.waitForFunction(() =>
          window.__sideRecovery.metrics().reads.includes("/fixture/checkouts/a/config.yaml"),
        );
        const panel = page.locator("[data-workspace-side-pane-panel]");
        assert.equal(await panel.getByTestId("side-pane-execution-error").count(), 0);
        await panel
          .getByText(/active_worktree/)
          .first()
          .waitFor();
        if (width === 390) await page.evaluate(() => window.__sideRecovery.close());
        await page.getByText("B config", { exact: true }).click();
        await panel.getByText("此目录已从会话工作集移除。").waitFor();
        assert.ok(
          (await page.evaluate(() => window.__sideRecovery.metrics().reads)).every(
            (path) => path === "/fixture/checkouts/a/config.yaml",
          ),
        );
      } finally {
        await page.close();
      }
    });
  }
});
