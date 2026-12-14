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
        await page.evaluate(() => globalThis.__gitCommitFixture.statusPanelRoles(true));
        await panel
          .locator('[data-status-section="roles"]')
          .getByTestId("status-panel-role-reviewer")
          .waitFor();
        assert.equal(await panel.isVisible(), true, "无 Git 时仍展示已启用的角色协作台");
        // 回归验证：无 Git 时角色区位于顶部，右上角悬浮控制按钮不得遮挡自动分工开关
        const autoToggle = panel.getByTestId("status-panel-auto-delegation-toggle");
        await autoToggle.waitFor();
        const overlapCheck = await panel.evaluate((element) => {
          const toggle = element.querySelector(
            '[data-testid="status-panel-auto-delegation-toggle"]',
          );
          const chromeButtons = Array.from(
            element.querySelectorAll('[data-status-panel-chrome="true"] button'),
          ).filter((btn) => {
            const rect = btn.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });
          if (!toggle || chromeButtons.length < 2)
            return {
              ok: false,
              reason: "missing visible chrome elements",
              count: chromeButtons.length,
            };
          const tr = toggle.getBoundingClientRect();
          const overlaps = chromeButtons.some((btn) => {
            const br = btn.getBoundingClientRect();
            return !(
              tr.right <= br.left ||
              tr.left >= br.right ||
              tr.bottom <= br.top ||
              tr.top >= br.bottom
            );
          });
          return {
            ok: !overlaps,
            toggleRight: tr.right,
            minChromeLeft: Math.min(...chromeButtons.map((b) => b.getBoundingClientRect().left)),
          };
        });
        assert.equal(
          overlapCheck.ok,
          true,
          `自动分工开关不得与右上角悬浮按钮重叠: ${JSON.stringify(overlapCheck)}`,
        );
        const panelScrollMeta = await panel.evaluate((element) => {
          const cardScroller = element.querySelector(".lcode-panel-scroll.lcode-panel-scroll-card");
          const rolesScroller = element.querySelector(
            '[data-status-section-scroll="roles"].lcode-panel-scroll',
          );
          const cardStyle = cardScroller ? getComputedStyle(cardScroller) : null;
          return {
            hasCardScroller: Boolean(cardScroller),
            hasRolesScroller: Boolean(rolesScroller),
            cardScrollbarColor: cardStyle?.scrollbarColor ?? null,
            cardScrollbarWidth: cardStyle?.scrollbarWidth ?? null,
            restThumbVar:
              cardStyle?.getPropertyValue("--lcode-panel-scrollbar-thumb").trim() ?? null,
          };
        });
        assert.deepEqual(
          panelScrollMeta,
          {
            hasCardScroller: true,
            hasRolesScroller: true,
            cardScrollbarColor: "auto",
            cardScrollbarWidth: "auto",
            restThumbVar: "transparent",
          },
          "浮层状态卡片和内部滚动区块应挂载细轨样式、常态隐藏滑块且不被 scrollbar-color 触发经典粗滚动条",
        );
        assert.equal(await autoToggle.getAttribute("aria-checked"), "true");
        await autoToggle.click();
        assert.equal(await autoToggle.getAttribute("aria-checked"), "false");
        const cardScroller = panel.locator(".lcode-panel-scroll.lcode-panel-scroll-card");
        await cardScroller.hover();
        const hoveredThumbVar = await cardScroller.evaluate((element) =>
          getComputedStyle(element).getPropertyValue("--lcode-panel-scrollbar-thumb").trim(),
        );
        assert.notEqual(
          hoveredThumbVar,
          "transparent",
          "悬停浮层状态卡片时应通过 --lcode-panel-scrollbar-thumb 显现细轨滑块",
        );
        assert.ok(hoveredThumbVar.length > 0);
        await page.evaluate(() => globalThis.__gitCommitFixture.statusPanelRoles(false));
        await panel.waitFor({ state: "hidden" });
        assert.deepEqual(errors, []);
        await originalTrigger.dispose();
      } finally {
        await page.close();
      }
    });
  }
});
