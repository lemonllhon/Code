import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("无内容的状态浮层隐藏且保留同 scope Git 控制器", { timeout: 180_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [1440, 390]) {
    await t.test(`${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const configure = async (layout, variant, repositoryAvailable, summaryAvailable = true) => {
        await page.evaluate(
          async ({ layout, variant, repositoryAvailable, summaryAvailable }) => {
            globalThis.__gitCommitFixture.statusPanel(layout, variant, repositoryAvailable);
            globalThis.__gitCommitFixture.gitSummaryAvailable(summaryAvailable);
            // 等待 React 提交和浏览器布局帧，直接检查最终可见性，不等待错误状态自行消失。
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
          },
          { layout, variant, repositoryAvailable, summaryAvailable },
        );
      };
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?panel&visualReview${width === 1440 ? "&light" : "&english"}`,
          { waitUntil: "domcontentloaded" },
        );
        await page.waitForFunction(() => globalThis.__gitCommitFixture?.navigationReady());
        await page.evaluate(() => globalThis.__gitCommitFixture.dirty([]));
        const panel = page.getByTestId("chat-summary-panel");
        const trigger = page.getByTestId("git-action-trigger");
        await trigger.waitFor({ state: "attached" });
        const originalTrigger = await trigger.elementHandle();
        // 与 SessionPane 的真实空内容路径一致：没有内容时 layoutMode 为 none。
        await configure("none", "panel", false);
        await mkdir(".artifacts/conversation-status-panel", { recursive: true });
        await page.screenshot({ path: `.artifacts/conversation-status-panel/empty-${width}.png` });
        assert.equal(await panel.isVisible(), false, "非 Git 目录不能留下带内边距的空白浮层");

        for (const layout of ["none", "auto", "inline"]) {
          for (const variant of [null, "panel", "mini"]) {
            for (const missingSummary of [false, true]) {
              await configure(layout, variant, missingSummary, !missingSummary);
              assert.equal(
                await panel.isVisible(),
                false,
                `${layout}/${variant ?? "auto"}/${missingSummary ? "摘要暂缺" : "无仓库"}`,
              );
              assert.equal(
                await originalTrigger.evaluate(
                  (element) =>
                    element.isConnected &&
                    element === document.querySelector('[data-testid="git-action-trigger"]'),
                ),
                true,
                "隐藏必须保留原 Git 控制器入口 DOM",
              );
              await configure(layout, variant, true);
              assert.equal(await panel.isVisible(), true, "Git 恢复后原浮层应恢复展示");
              assert.equal(
                await originalTrigger.evaluate(
                  (element) =>
                    element.isConnected &&
                    element === document.querySelector('[data-testid="git-action-trigger"]'),
                ),
                true,
              );
            }
          }
        }
        await configure("none", "panel", false);
        await page.evaluate(() => globalThis.__gitCommitFixture.statusPanelPlan(true));
        await panel
          .locator('[data-status-section="plan"]')
          .getByText("状态面板回归待办", { exact: true })
          .waitFor();
        assert.equal(await panel.isVisible(), true, "无 Git 时仍展示已有待办");
        await page.evaluate(() => globalThis.__gitCommitFixture.statusPanelPlan(false));
        await panel.waitFor({ state: "hidden" });
        assert.deepEqual(errors, []);
        await originalTrigger.dispose();
      } finally {
        await page.close();
      }
    });
  }
});
