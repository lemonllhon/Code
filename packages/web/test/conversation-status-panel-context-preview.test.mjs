import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function checkMemoryTurns(page, panel, { mobile }) {
  const main = panel.getByTestId("status-panel-context-memory-recall");
  const history = panel.getByTestId("status-panel-context-memory-history-toggle");
  const muted = panel.getByTestId("status-panel-context-memory-muted-toggle");
  const items = panel.getByTestId("status-panel-context-memory-item");
  const layout = panel.locator('[data-memory-filename="panel-layout.md"]');
  const oldRule = panel.locator('[data-memory-filename="git-workflow.md"]');
  const dialog = page.getByTestId("status-panel-context-preview-dialog");
  const switchTurn = (recallTurn) =>
    page.evaluate(
      (turn) => globalThis.__statusPanelStageFixture.configure({ recallTurn: turn }),
      recallTurn,
    );

  // 屏蔽只影响后续轮次，本轮已发生的四次注入仍应计数。
  await layout.getByTestId("status-panel-context-memory-mute-toggle").click();
  assert.match(await main.textContent(), /本轮命中\s*4\s*条/u);
  assert.equal(await dialog.count(), 0);
  assert.equal(await items.count(), 3);
  await muted.click();
  assert.equal(await layout.getAttribute("data-memory-muted"), "true");

  // 第二轮四个新文件加一个未注入候选，不能显示历史累计八条。
  await switchTurn(2);
  await panel.locator('[data-memory-filename="report-review.md"]').waitFor();
  assert.match(await main.textContent(), /本轮命中\s*4\s*条/u);
  assert.equal(await items.count(), 4);
  assert.equal(await oldRule.count(), 0);
  assert.equal(await layout.count(), 0);
  await panel.getByTestId("status-panel-context-project-rules").click();
  await page.mouse.move(0, 0);
  await panel.getByTestId("status-panel-context-memory-recall-list").scrollIntoViewIfNeeded();
  await panel.screenshot({
    path: `.artifacts/conversation-status-panel/memory-current-turn-${mobile ? 390 : 1440}.png`,
  });
  if (!mobile) {
    await main.click();
    await page.mouse.move(0, 0);
    await main.hover();
    const overview = page.locator(
      '[data-testid="status-panel-context-hover-preview"][data-preview-kind="memory-overview"]',
    );
    await overview.waitFor({ state: "visible" });
    const text = await overview.textContent();
    assert.match(text, /核对报告摘要/u);
    assert.doesNotMatch(text, /提交审核与分支切换|状态面板宽屏自适应/u);
    await main.click();
  }

  await history.click();
  await oldRule.waitFor({ state: "visible" });
  if (mobile) {
    await oldRule.getByTestId("status-panel-context-memory-trigger").click();
    await dialog.waitFor({ state: "visible" });
    assert.match(await dialog.textContent(), /历史/u);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }
  await muted.click();
  assert.equal(await layout.getAttribute("data-memory-muted"), "true");
  if (mobile) {
    await layout.getByTestId("status-panel-context-memory-mute-toggle").click();
    assert.equal(await muted.count(), 0);
    assert.match(await main.textContent(), /本轮命中\s*4\s*条/u);
    await history.click();
    assert.equal(await layout.count(), 0, "恢复候选不能将其补记为本轮命中");
  }

  await switchTurn(3);
  await main.filter({ hasText: "本轮暂无命中" }).waitFor();
  assert.equal(await items.count(), 0, "新轮无召回，旧轮和屏蔽组应重置为折叠");
  if (!mobile) {
    await muted.click();
    await layout.getByTestId("status-panel-context-memory-mute-toggle").click();
    assert.equal(await muted.count(), 0);
    assert.equal(await items.count(), 0);
  }
  await history.click();
  assert.equal(await items.count(), 8);
  assert.equal(await layout.getAttribute("data-memory-muted"), "false");
  assert.match(await main.textContent(), /本轮暂无命中/u);
}

test(
  "状态面板项目规则与记忆召回悬停左浮预览、滚动可读及 390px 触屏点击详情互不干扰",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const waitFrames = (page) =>
      page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );

    await t.test("1440px 桌面端收起态总览悬停、展开态左浮正文预览与屏蔽隔离", async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?statusPanelStage`,
          { waitUntil: "domcontentloaded" },
        );
        await page.waitForFunction(() => globalThis.__statusPanelStageFixture?.ready());
        const panel = page.getByTestId("chat-summary-panel");
        await panel.waitFor({ state: "visible" });

        // 1. 收起态移入「项目规则」主行：左侧弹出收起速览卡且不压住面板
        await panel.getByTestId("status-panel-context-project-rules").hover();
        const rulesOverview = page.locator(
          '[data-testid="status-panel-context-hover-preview"][data-preview-kind="rules-overview"]',
        );
        await rulesOverview.waitFor({ state: "visible" });
        const overviewGeometry = await page.evaluate(() => {
          const p = document.querySelector('[data-testid="chat-summary-panel"]');
          const h = document.querySelector('[data-testid="status-panel-context-hover-preview"]');
          if (!p || !h) return null;
          const pr = p.getBoundingClientRect();
          const hr = h.getBoundingClientRect();
          return {
            panelLeft: pr.left,
            hoverRight: hr.right,
            hoverLeft: hr.left,
            text: h.textContent,
          };
        });
        assert.ok(overviewGeometry, "应渲染项目规则收起态速览浮层");
        assert.ok(
          overviewGeometry.hoverRight <= overviewGeometry.panelLeft + 1,
          `浮层应严格位于状态面板左侧: ${JSON.stringify(overviewGeometry)}`,
        );
        assert.match(overviewGeometry.text ?? "", /AGENTS\.md/u);
        assert.match(overviewGeometry.text ?? "", /packages\/ui/u);

        // 2. 收起态移入「记忆召回」主行：左侧弹出召回总览卡含完整标题与摘要
        await panel.getByTestId("status-panel-context-memory-recall").hover();
        const memOverview = page.locator(
          '[data-testid="status-panel-context-hover-preview"][data-preview-kind="memory-overview"]',
        );
        await memOverview.waitFor({ state: "visible" });
        const memOverviewText = await memOverview.textContent();
        assert.match(memOverviewText ?? "", /状态面板宽屏自适应高度与窄屏浮层断点规则/u);
        assert.match(memOverviewText ?? "", /宽屏态放开面板高度/u);

        // 3. 展开项目规则与记忆召回，移入规则文件行并在浮层内滚动
        await panel.getByTestId("status-panel-context-project-rules").click();
        await panel.getByTestId("status-panel-context-memory-recall").click();
        await waitFrames(page);

        await panel.locator('[data-rule-key="agents-md"]').hover();
        const ruleHover = page.locator(
          '[data-testid="status-panel-context-hover-preview"][data-preview-kind="rule"]',
        );
        await ruleHover.waitFor({ state: "visible" });
        const ruleText = await ruleHover.textContent();
        assert.match(ruleText ?? "", /核心原则/u);
        assert.match(ruleText ?? "", /pnpm typecheck/u);

        // 将鼠标直接移入浮层卡内应保持打开且正文容器可滚动
        await ruleHover.hover();
        const ruleScrollCheck = await ruleHover.evaluate(async (el) => {
          // HoverCard 从右侧滑入时已可见，应在动画落位后检查与面板的实际间距。
          await Promise.all(el.getAnimations().map((animation) => animation.finished));
          const panelEl = document.querySelector('[data-testid="chat-summary-panel"]');
          const scroller = el.querySelector(".lcode-panel-scroll");
          const rect = el.getBoundingClientRect();
          const panelRect = panelEl?.getBoundingClientRect();
          if (scroller) scroller.scrollTop = 120;
          return {
            hoverRight: rect.right,
            panelLeft: panelRect?.left ?? 0,
            scrollHeight: scroller?.scrollHeight ?? 0,
            clientHeight: scroller?.clientHeight ?? 0,
            scrollTop: scroller?.scrollTop ?? 0,
          };
        });
        assert.ok(
          ruleScrollCheck.hoverRight <= ruleScrollCheck.panelLeft + 1,
          JSON.stringify(ruleScrollCheck),
        );
        assert.ok(
          ruleScrollCheck.scrollHeight > ruleScrollCheck.clientHeight &&
            ruleScrollCheck.scrollTop > 0,
          `长规则正文应可在悬停卡内滚动: ${JSON.stringify(ruleScrollCheck)}`,
        );

        await mkdir(".artifacts/conversation-status-panel", { recursive: true });
        await page.screenshot({
          path: ".artifacts/conversation-status-panel/context-hover-rule-1440.png",
        });

        // 4. 移入「项目概况」行：零读盘展示包管理器、脚本与文件 chips
        await panel.locator('[data-rule-key="ui-facts"]').hover();
        const factsHover = page.locator(
          '[data-testid="status-panel-context-hover-preview"][data-preview-key="ui-facts"]',
        );
        await factsHover.waitFor({ state: "visible" });
        const factsText = await factsHover.textContent();
        assert.match(factsText ?? "", /pnpm/u);
        assert.match(factsText ?? "", /typecheck/u);
        assert.match(factsText ?? "", /package\.json/u);

        // 5. 移入具体记忆召回触发区：展示完整标题、文件名、摘要与正文
        const firstMemoryItem = panel
          .locator('[data-testid="status-panel-context-memory-item"]')
          .first();
        await firstMemoryItem.getByTestId("status-panel-context-memory-trigger").hover();
        const memoryHover = page.locator(
          '[data-testid="status-panel-context-hover-preview"][data-preview-kind="memory"]',
        );
        await memoryHover.waitFor({ state: "visible" });
        const memoryHoverText = await memoryHover.textContent();
        assert.match(memoryHoverText ?? "", /panel-layout\.md/u);
        assert.match(memoryHoverText ?? "", /命中正文详情/u);

        await page.screenshot({
          path: ".artifacts/conversation-status-panel/context-hover-memory-1440.png",
        });

        await checkMemoryTurns(page, panel, { mobile: false });

        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });

    await t.test("390px 窄屏禁用左浮 HoverCard，点击条目打开自适应详情弹窗且屏蔽隔离", async () => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?statusPanelStage`,
          { waitUntil: "domcontentloaded" },
        );
        await page.waitForFunction(() => globalThis.__statusPanelStageFixture?.ready());
        await page.evaluate(() =>
          globalThis.__statusPanelStageFixture.configure({
            stageHeight: 820,
            richContent: true,
            layoutMode: "inline",
            variant: "panel",
          }),
        );
        await waitFrames(page);

        const panel = page.getByTestId("chat-summary-panel");
        await panel.getByTestId("status-panel-context-project-rules").click();
        await panel.getByTestId("status-panel-context-memory-recall").click();
        await waitFrames(page);

        // 390px 窄屏悬停不应强行弹出左侧 HoverCard
        await panel.locator('[data-rule-key="agents-md"]').hover();
        await page.waitForTimeout(260);
        assert.equal(
          await page.getByTestId("status-panel-context-hover-preview").count(),
          0,
          "390px 窄屏不应渲染桌面左浮 HoverCard",
        );

        // 点击规则行弹出自适应详情弹窗
        await panel.locator('[data-rule-key="agents-md"]').click();
        const dialog = page.getByTestId("status-panel-context-preview-dialog");
        await dialog.waitFor({ state: "visible" });
        const dialogBox = await dialog.boundingBox();
        assert.ok(dialogBox && dialogBox.x >= 0 && dialogBox.x + dialogBox.width <= 390.5);
        assert.match((await dialog.textContent()) ?? "", /核心原则/u);

        await mkdir(".artifacts/conversation-status-panel", { recursive: true });
        await page.waitForFunction(() => {
          const el = document.querySelector('[data-testid="status-panel-context-preview-dialog"]');
          return el ? Number.parseFloat(getComputedStyle(el).opacity) >= 0.99 : false;
        });
        await page.screenshot({
          path: ".artifacts/conversation-status-panel/context-dialog-mobile-390.png",
        });

        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });

        // 点击记忆文字触发区弹出记忆详情弹窗，点击屏蔽按钮则直接切换不弹弹窗
        const firstMem = panel.locator('[data-testid="status-panel-context-memory-item"]').first();
        await firstMem.getByTestId("status-panel-context-memory-trigger").click();
        await dialog.waitFor({ state: "visible" });
        assert.match((await dialog.textContent()) ?? "", /命中正文详情/u);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });

        await checkMemoryTurns(page, panel, { mobile: true });

        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
  },
);
