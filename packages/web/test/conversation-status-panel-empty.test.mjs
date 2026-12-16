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
        const badge = width === 1440 ? "只读" : "Read-only";
        const reviewer = panel.getByTestId("status-panel-role-reviewer");
        const backend = panel.getByTestId("status-panel-role-backend");
        assert.equal(await reviewer.getByText(badge, { exact: true }).isVisible(), true);
        assert.equal(await backend.getByText(badge, { exact: true }).count(), 0);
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

        // 回归验证：3 条并行运行中子智能体采用紧凑两行布局（角色徽标与纯时长同排、无“已运行”前缀），
        // 且桌面与手机视口下 3 条可同屏完整展示、无元素重叠且打开/停止交互互不干扰。
        await page.evaluate(() => {
          const startedAt = Date.now() - 85_000;
          globalThis.__gitCommitFixture.statusPanelSubagents(
            [
              {
                agentId: "agent-1",
                childSessionId: "child-backend-1",
                subagentType: "backend",
                title: "Rust 复查失效与恢复",
                status: "running",
                startedAt,
              },
              {
                agentId: "agent-2",
                childSessionId: "child-backend-2",
                subagentType: "backend",
                title: "兼容旧客户端符号消歧与长标题单行截断校验",
                status: "running",
                startedAt: startedAt + 1_000,
              },
              {
                agentId: "agent-3",
                childSessionId: "child-tester-3",
                subagentType: "tester",
                title: "验证桌面与远端回归",
                status: "running",
                startedAt: startedAt + 2_000,
              },
            ],
            [
              {
                workId: "work-backend-2",
                kind: "subagent",
                childSessionId: "child-backend-2",
                title: "兼容旧客户端符号消歧与长标题单行截断校验",
                status: "running",
                startedAt: startedAt + 1_000,
                cancellable: true,
              },
            ],
            true,
          );
        });
        const agentItems = panel.locator('[data-background-task-kind="agent"]');
        await agentItems.nth(2).waitFor({ state: "visible" });
        // 等待折叠区展开/收起有限时长 CSS 动画落稳（跳过无限脉冲动画）后再截图，确保视觉复核拿到终态帧。
        await panel.evaluate(async (element) => {
          const finite = element
            .getAnimations({ subtree: true })
            .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
          await Promise.allSettled(finite.map((animation) => animation.finished));
        });
        await page.screenshot({
          path: `.artifacts/conversation-status-panel/running-agents-${width}.png`,
        });
        const agentLayout = await panel.evaluate((element) => {
          const scroller = element.querySelector('[data-status-section-scroll="agent"]');
          const items = Array.from(element.querySelectorAll('[data-background-task-kind="agent"]'));
          return {
            nestedButtons: element.querySelectorAll("button button").length,
            horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
            fitsAllThreeWithoutScroll: scroller
              ? scroller.scrollHeight <= scroller.clientHeight + 1
              : false,
            scrollHeight: scroller?.scrollHeight ?? 0,
            clientHeight: scroller?.clientHeight ?? 0,
            rows: items.map((item) => {
              const rect = item.getBoundingClientRect();
              const roleEl = item.querySelector('[data-testid^="running-subagent-role-"]');
              const elapsedEl = item.querySelector('[data-testid="running-subagent-elapsed"]');
              const roleRect = roleEl?.getBoundingClientRect();
              const elapsedRect = elapsedEl?.getBoundingClientRect();
              const sameLine =
                Boolean(roleRect && elapsedRect) &&
                Math.abs(
                  roleRect.top + roleRect.height / 2 - (elapsedRect.top + elapsedRect.height / 2),
                ) <= 6;
              const noOverlap =
                Boolean(roleRect && elapsedRect) && roleRect.right <= elapsedRect.left + 1;
              return {
                height: Math.round(rect.height),
                elapsedText: elapsedEl?.textContent?.trim() ?? "",
                elapsedAria: elapsedEl?.getAttribute("aria-label") ?? "",
                sameLine,
                noOverlap,
              };
            }),
          };
        });
        assert.equal(agentLayout.nestedButtons, 0, "智能体行不得存在嵌套 button");
        assert.equal(agentLayout.horizontalOverflow, false, "智能体行不得触发横向溢出");
        assert.equal(
          agentLayout.fitsAllThreeWithoutScroll,
          true,
          `3 条运行中智能体应同屏可见无需滚动: ${JSON.stringify(agentLayout)}`,
        );
        for (const row of agentLayout.rows) {
          assert.ok(row.height <= 64, `紧凑智能体行高度应 <= 64px，实测: ${JSON.stringify(row)}`);
          assert.equal(row.sameLine, true, `角色徽标与时长应同排对齐: ${JSON.stringify(row)}`);
          assert.equal(row.noOverlap, true, `角色徽标与时长不得重叠: ${JSON.stringify(row)}`);
          assert.doesNotMatch(
            row.elapsedText,
            /已运行|Running for/u,
            `视觉时长应省略冗余前缀: ${row.elapsedText}`,
          );
          assert.match(
            row.elapsedText,
            width === 1440 ? /^\d+分\d+秒$|^\d+秒$|^\d+分$/u : /^\d+m \d+s$|^\d+s$|^\d+m$/u,
            `视觉时长应为纯紧凑时间格式: ${row.elapsedText}`,
          );
          assert.match(
            row.elapsedAria,
            width === 1440 ? /^已运行 /u : /^Running for /u,
            `无障碍 aria-label 应保留完整朗读文案: ${row.elapsedAria}`,
          );
        }
        // 点击行打开子会话，点击停止仅触发取消而不误开子会话
        await agentItems.nth(0).locator('[data-running-subagent-session-trigger="true"]').click();
        await agentItems.nth(1).getByTestId("v4-background-work-cancel-work-backend-2").click();
        const interaction = await page.evaluate(() => ({
          opened: globalThis.__gitCommitFixture.openedSubagentSessions(),
          cancelled: globalThis.__gitCommitFixture.cancelledBackgroundWorkIds(),
        }));
        assert.deepEqual(interaction, {
          opened: ["child-backend-1"],
          cancelled: ["work-backend-2"],
        });
        await page.evaluate(() =>
          globalThis.__gitCommitFixture.statusPanelSubagents([], [], false),
        );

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

test(
  "project team picker combines overlapping teams and restores global roles",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?teams&english`,
        );
        const roles = page.getByTestId("effective-roles");
        await roles.waitFor();
        assert.match(await roles.innerText(), /\(10\)/u);
        for (const name of ["frontend", "backend"])
          await page.getByTestId("select-team-" + name).click();
        assert.match(await roles.innerText(), /\(6\)/u);
        await page.getByRole("button", { name: "Use global roles" }).click();
        assert.match(await roles.innerText(), /\(10\)/u);
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?teams&manage&english`,
        );
        const manager = page.getByTestId("role-teams");
        await manager.locator("summary").click();
        await manager.getByRole("button", { name: "Create team" }).click();
        await manager.getByRole("textbox").fill("Test group");
        await manager.getByRole("checkbox").first().click();
        await manager.getByRole("button", { name: "Save" }).click();
        await manager.getByText("Test group", { exact: false }).first().waitFor();
        await manager.getByRole("button", { name: "Delete", exact: true }).last().click();
        await manager.getByRole("button", { name: "Confirm deletion" }).click();
        await manager
          .getByText("Test group", { exact: false })
          .first()
          .waitFor({ state: "hidden" });
      } finally {
        await page.close();
      }
    }
  },
);

test("model plans can be created and assigned to a project", { timeout: 120000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  try {
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?plans&english`);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const manage = button("Manage plans");
    const back = button("Back to subagents");
    const role = page.getByLabel("Role model exceptions");
    const project = page.getByLabel("Project model plan");
    const remove = button("Delete");
    await button("Go to subagents").click();
    await role.selectOption("tester");
    await manage.click();
    await button("New plan").click();
    await page.getByLabel("Plan name").fill("Mobile");
    await page.getByLabel("Deep", { exact: true }).selectOption({ index: 2 });
    await button("Save").click();
    await page.getByLabel("Global default").selectOption("new");
    await back.click();
    assert.equal(await role.inputValue(), "tester");
    await page.getByText("Global default · Mobile", { exact: true }).waitFor();
    await page.getByLabel("Follow plan", { exact: true }).selectOption("parent");
    await page.getByLabel("Reasoning", { exact: true }).selectOption("high");
    assert.equal(await page.getByLabel("Reasoning", { exact: true }).inputValue(), "high");
    await page.getByLabel("Scope").selectOption("p");
    await project.selectOption({ label: "Mobile" });
    await manage.click();
    await page.getByLabel("Global default").selectOption("");
    assert.ok(await remove.isDisabled());
    await button("Edit").click();
    assert.equal(await page.getByLabel("Deep", { exact: true }).inputValue(), "2");
    await page.getByLabel("Plan name").fill("Updated");
    await button("Save").click();
    await back.click();
    assert.equal(await project.inputValue(), "new");
    assert.equal(await project.locator("option:checked").innerText(), "Updated");
    await project.selectOption("");
    await manage.click();
    await page.getByLabel("Global default").selectOption("new");
    assert.ok(await remove.isDisabled());
    await back.click();
    assert.match(await project.locator("option:checked").innerText(), /Updated/);
    await manage.click();
    await page.getByLabel("Global default").selectOption("");
    await remove.click();
    await button("Confirm deletion").click();
    await back.click();
    assert.equal(await project.locator("option").count(), 1);
  } finally {
    await page.close();
  }
});
