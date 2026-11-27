import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("完整计划独立于执行目录和远端附件", { timeout: 180_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const fixture = `http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html?plan-card`;
  const planSelector = '[data-plan-detail-tool-call-id="plan-card"]';
  for (const width of [1280, 390]) {
    await t.test(`${width}px 执行目录等待及失败`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      page.setDefaultTimeout(10_000);
      try {
        await page.goto(`${fixture}&worktree&fail-read`);
        await page.waitForFunction(() => window.__sideRecovery?.metrics().subscribeAttempts === 1);
        await page.getByRole("button", { name: "查看完整计划", exact: true }).click();
        const plan = page.locator(planSelector);
        await plan.getByText("Full plan from card", { exact: true }).waitFor();
        const planFile = plan.getByRole("button", { name: "Fixture file", exact: true });
        assert.equal(await planFile.count(), 0);
        assert.equal(await plan.getByRole("button", { name: "Fixture website" }).isVisible(), true);
        assert.equal(await page.getByTestId("side-pane-execution-loading").count(), 0);
        await plan.evaluate((node) => (window.__visiblePlan = node));

        await page.evaluate(() => window.__sideRecovery.ready());
        await page.waitForFunction(() => window.__sideRecovery.metrics().error);
        assert.equal(await plan.isVisible(), true);
        assert.equal(await page.getByTestId("side-pane-execution-error").count(), 0);
        assert.equal(await plan.evaluate((node) => node === window.__visiblePlan), true);
        const beforeGit = await page.evaluate(() => window.__sideRecovery.metrics().gitReads);

        // 通过宿主的审查入口选择 Git，移动端抽屉打开时背景会被正常屏蔽。
        await page.evaluate(() => window.__sideRecovery.openGit());
        const error = page.getByTestId("side-pane-execution-error");
        await error.waitFor();
        assert.equal(
          await error.getByRole("button", { name: "重试", exact: true }).isVisible(),
          true,
        );
        assert.equal(await plan.isVisible(), false);
        assert.equal(
          await page.evaluate(() => window.__sideRecovery.metrics().gitReads),
          beforeGit,
        );

        await page.locator('[data-side-pane-tab-id^="plan-detail:"]').click();
        await plan.waitFor();
        assert.equal(await plan.evaluate((node) => node === window.__visiblePlan), true);
        await page.evaluate(() => {
          window.__sideRecovery.repair();
          window.__sideRecovery.openGit();
        });
        await error.getByRole("button", { name: "重试", exact: true }).click();
        await page.waitForFunction(() => window.__sideRecovery.metrics().path);
        await page.locator('[data-side-pane-tab-id^="plan-detail:"]').click();
        await planFile.waitFor();
        assert.equal(await plan.evaluate((node) => node === window.__visiblePlan), true);
      } finally {
        await page.close();
      }
    });
  }

  await t.test("远端附件注册后更新正文，断开后保留正文", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(10_000);
    try {
      await page.goto(`${fixture}&plan-detail-attachment`);
      await page.waitForFunction(() => window.__sideRecovery?.metrics().subscribeAttempts === 1);
      await page.evaluate(() => window.__sideRecovery.ready());
      await page.waitForFunction(() => window.__sideRecovery.metrics().path);
      const openPlan = page.getByRole("button", { name: "查看完整计划", exact: true });
      await openPlan.click();
      const plan = page.locator(planSelector);
      await plan.getByText("Full plan from card", { exact: true }).waitFor();
      const planFile = plan.getByRole("button", { name: "Fixture file", exact: true });
      assert.equal(await planFile.count(), 0);
      await plan.evaluate((node) => (window.__visiblePlan = node));
      assert.deepEqual(
        await page.evaluate(() => window.__sideRecovery.metrics().planAttachmentParents),
        [],
      );

      await page.evaluate(() => window.__sideRecovery.registerPlanAttachment());
      const liveBody = plan.getByText("Full plan from parent", { exact: true });
      await liveBody.waitFor();
      await planFile.waitFor();
      assert.deepEqual(
        await page.evaluate(() => window.__sideRecovery.metrics().planAttachmentParents),
        ["parent"],
      );
      await page.evaluate(() => window.__sideRecovery.unregisterPlanAttachment());
      // 重开同一工具调用，确认未重新挂载正文或退回旧版本。
      await openPlan.click();
      await liveBody.waitFor();
      assert.equal(await planFile.count(), 0);
      assert.equal(await plan.evaluate((node) => node === window.__visiblePlan), true);
      assert.equal(await page.locator('[data-side-pane-tab-id^="plan-detail:"]').count(), 1);
      assert.equal(await page.evaluate(() => window.__sideRecovery.metrics().subscribeAttempts), 1);
    } finally {
      await page.close();
    }
  });
});

test("Git 与计划互相关闭后，剩余内容保留原实例且位于可见区域", { timeout: 180_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html`, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    await page.waitForFunction(() => window.__sideRecovery?.metrics().subscribeAttempts === 1);
    await page.evaluate(() => window.__sideRecovery.ready());
    await page.waitForFunction(() => window.__sideRecovery.metrics().path);
    await page.getByRole("button", { name: "打开 Git 和计划", exact: true }).click();
    const panel = page.locator("[data-workspace-side-pane-panel]");
    const tabs = page.locator("[data-side-pane-tab-id]");
    const plan = page.locator('[data-plan-detail-tool-call-id="plan-A"]');
    const gitControl = panel.getByRole("combobox", { includeHidden: true });
    await plan.waitFor();
    assert.equal(await tabs.count(), 2);
    const planTabId = await tabs.last().getAttribute("data-side-pane-tab-id");
    await tabs.first().click();
    await gitControl.waitFor();
    for (const survivor of [plan, gitControl]) {
      const element = await survivor.elementHandle();
      assert.ok(element);
      await panel.getByRole("button", { name: "搜索标签页", exact: true }).first().click();
      const overview = page.locator('[data-slot="popover-content"]');
      await overview
        .getByRole("button", { name: /^关闭 /u })
        .first()
        .click();
      await page.keyboard.press("Escape");
      await overview.waitFor({ state: "detached" });
      await survivor.waitFor();
      const result = await element.evaluate((node) => {
        const dock = document.querySelector("[data-side-pane-dock-slot]");
        const dockRect = dock.getBoundingClientRect();
        const rect = node.getBoundingClientRect();
        return {
          connected: node.isConnected,
          hostCount: dock.children.length,
          withinPanel: rect.top < dockRect.bottom && rect.bottom > dockRect.top,
        };
      });
      await element.dispose();
      assert.deepEqual(result, { connected: true, hostCount: 1, withinPanel: true });
      if (survivor === plan) {
        assert.match(await plan.innerText(), /Full plan body A/u);
        await page.getByRole("button", { name: "审查", exact: true }).click();
        await gitControl.waitFor();
        await page.locator(`[data-side-pane-tab-id="${planTabId}"]`).click();
        await plan.waitFor();
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test(
  "关闭活动计划后移除共享 dock 中的空容器，保留另一个计划正文",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      await t.test(`${width}px close and reopen plans`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 820 } });
        page.setDefaultTimeout(10_000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html${width === 390 ? "?english&worktree" : ""}`,
            { waitUntil: "domcontentloaded", timeout: 30_000 },
          );
          await page.waitForFunction(
            () => window.__sideRecovery?.metrics().subscribeAttempts === 1,
          );
          await page.evaluate(() => window.__sideRecovery.ready());
          await page.waitForFunction(() => window.__sideRecovery.metrics().path);
          for (let round = 0; round < 2; round++) {
            await page.getByRole("button", { name: "打开计划 A 和 B", exact: true }).click();
            const planA = page.locator('[data-plan-detail-tool-call-id="plan-A"]');
            const planB = page.locator('[data-plan-detail-tool-call-id="plan-B"]');
            await planB.waitFor();
            const tabs = page.locator("[data-side-pane-tab-id]");
            assert.equal(await tabs.count(), 2);
            await tabs.first().click();
            await planA.waitFor();
            await page.evaluate(() => {
              const dock = document.querySelector("[data-side-pane-dock-slot]");
              window.__closedPlanHost = dock.firstElementChild;
              window.__survivingPlan = document.querySelector(
                '[data-plan-detail-tool-call-id="plan-B"]',
              );
            });
            await tabs.first().getByRole("button").click();
            await planA.waitFor({ state: "detached" });
            await planB.waitFor();
            const result = await page.evaluate(() => {
              const dock = document.querySelector("[data-side-pane-dock-slot]");
              const plan = document.querySelector('[data-plan-detail-tool-call-id="plan-B"]');
              const dockRect = dock.getBoundingClientRect();
              const planRect = plan.getBoundingClientRect();
              return {
                oldHostConnected: window.__closedPlanHost.isConnected,
                hostCount: dock.children.length,
                samePlan: plan === window.__survivingPlan,
                withinPanel: planRect.top < dockRect.bottom && planRect.bottom > dockRect.top,
              };
            });
            assert.deepEqual(result, {
              oldHostConnected: false,
              hostCount: 1,
              samePlan: true,
              withinPanel: true,
            });
            assert.match(await planB.innerText(), /Full plan body B/u);
            await tabs.first().getByRole("button").click();
            await planB.waitFor({ state: "detached" });
            await page.waitForFunction(() => !window.__sideRecovery.metrics().open);
          }
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }
  },
);

test(
  "右侧面板的切换、打开、审查保留加载/错误入口并等待冷会话恢复",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    await mkdir(".artifacts/side-pane-recovery", { recursive: true });
    for (const width of [1280, 390])
      for (const action of ["toggle", "open", "review"]) {
        await t.test(`${width}px ${action}`, async () => {
          const page = await browser.newPage({ viewport: { width, height: 820 } });
          page.setDefaultTimeout(10_000);
          const english = width === 390;
          const errors = [];
          page.on("pageerror", (error) => errors.push(error.message));
          const metrics = () => page.evaluate(() => window.__sideRecovery.metrics());
          try {
            await page.goto(
              `http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html?${english ? "english&worktree" : "local"}`,
              { waitUntil: "domcontentloaded", timeout: 30_000 },
            );
            await page.waitForFunction(
              () => window.__sideRecovery?.metrics().subscribeAttempts === 1,
            );
            // 测真实按钮，而非直接把 React 状态设成 open。
            if (action === "toggle")
              await page.getByTestId("recovery-header").getByRole("button").click();
            else
              await page
                .getByRole("button", { name: action === "open" ? "打开" : "审查", exact: true })
                .click();
            const panel = page.locator("[data-workspace-side-pane-panel]");
            const loading = page.getByTestId("side-pane-execution-loading");
            await loading.waitFor();
            assert.equal(
              (await metrics()).earlyReads,
              0,
              "readSession must wait for shared cold resume",
            );
            assert.equal(await page.getByTestId("recovery-header").getByRole("button").count(), 1);
            await page.waitForFunction(
              () =>
                document.querySelector("[data-workspace-side-pane-panel]")?.getBoundingClientRect()
                  .width >= 240,
            );
            await page.evaluate(() => {
              window.__keptSidePanel = document.querySelector("[data-workspace-side-pane-panel]");
              window.__sideRecovery.ready();
            });
            await loading.waitFor({ state: "detached" });
            const expectedPath = english ? "/fixture/checkouts/parent" : "/fixture/repo";
            await page.waitForFunction(
              (path) => window.__sideRecovery.metrics().path === path,
              expectedPath,
            );
            assert.equal(
              (await metrics()).subscribes,
              1,
              "chat and execution hook share one subscription",
            );
            if (action === "open")
              await panel.getByText("Preview content", { exact: true }).waitFor();
            if (action === "review") await panel.locator('[role="combobox"]').waitFor();
            await page.evaluate(() => window.__sideRecovery.failRead());
            const failure = page.getByTestId("side-pane-execution-error");
            await failure.waitFor();
            assert.match(await failure.innerText(), /会话目录|session directory/i);
            assert.equal(await page.getByTestId("recovery-header").getByRole("button").count(), 1);
            assert.equal(
              await page.evaluate(
                () =>
                  window.__keptSidePanel ===
                  document.querySelector("[data-workspace-side-pane-panel]"),
              ),
              true,
            );
            if (english)
              await panel.getByRole("button", { name: "Collapse side pane", exact: true }).click();
            else await page.getByTestId("recovery-header").getByRole("button").click();
            await page.waitForFunction(() => !window.__sideRecovery.metrics().open);
            await page.getByTestId("recovery-header").getByRole("button").click();
            await failure.waitFor();
            await page.evaluate(() => window.__sideRecovery.repair());
            await failure
              .getByRole("button", { name: english ? "Retry" : "重试", exact: true })
              .click();
            await failure.waitFor({ state: "detached" });
            await page.waitForFunction(
              (path) => window.__sideRecovery.metrics().path === path,
              expectedPath,
            );
            if (action === "open")
              await panel.getByText("Preview content", { exact: true }).waitFor();
            if (action === "review") await panel.locator('[role="combobox"]').waitFor();
            const before = await metrics();
            await page.evaluate(() => window.__sideRecovery.refresh());
            await page.waitForFunction(
              (n) => window.__sideRecovery.metrics().gitReads > n,
              before.gitReads,
            );
            assert.equal(
              (await metrics()).sessionReads,
              before.sessionReads,
              "Git refresh never invalidates execution",
            );
            await page.screenshot({ path: `.artifacts/side-pane-recovery/${width}-${action}.png` });
            assert.deepEqual(errors, []);
          } catch (error) {
            t.diagnostic(
              JSON.stringify({
                action,
                width,
                metrics: await metrics(),
                errors,
                text: (await page.locator("body").innerText()).slice(0, 1200),
              }),
            );
            throw error;
          } finally {
            await page.close();
          }
        });
      }
    for (const width of [1280, 390])
      await t.test(`${width}px subscription failure retries shared recovery`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 820 } });
        page.setDefaultTimeout(10_000);
        const english = width === 390;
        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html?fail-subscribe${english ? "&english&worktree" : ""}`,
            { waitUntil: "domcontentloaded", timeout: 30_000 },
          );
          await page.waitForFunction(() => window.__sideRecovery?.metrics().error);
          await page.getByRole("button", { name: "打开", exact: true }).click();
          const failure = page.getByTestId("side-pane-execution-error");
          await failure.waitFor();
          assert.equal(await page.getByTestId("recovery-header").getByRole("button").count(), 1);
          assert.equal(await page.evaluate(() => window.__sideRecovery.metrics().earlyReads), 0);
          await page.evaluate(() => window.__sideRecovery.repair());
          await failure
            .getByRole("button", { name: english ? "Retry" : "重试", exact: true })
            .click();
          await page
            .locator("[data-workspace-side-pane-panel]")
            .getByText("Preview content", { exact: true })
            .waitFor();
          assert.equal(
            await page.evaluate(() => window.__sideRecovery.metrics().subscribeAttempts),
            2,
          );
        } finally {
          await page.close();
        }
      });
  },
);
