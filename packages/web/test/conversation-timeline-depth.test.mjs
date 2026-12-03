import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function nextPaint(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function assertNoTurnOverlap(page) {
  const overlap = await page.locator("[data-v4-timeline-virtual-history]").evaluate((history) => {
    const turns = [...history.querySelectorAll(":scope > [data-v4-turn-unit]")];
    return turns.slice(1).flatMap((turn, index) => {
      const previous = turns[index].getBoundingClientRect();
      const current = turn.getBoundingClientRect();
      return previous.bottom > current.top + 1
        ? [
            {
              previous: turns[index].dataset.turnId,
              next: turn.dataset.turnId,
              pixels: previous.bottom - current.top,
            },
          ]
        : [];
    });
  });
  assert.deepEqual(overlap, [], "相邻轮次必须在测高完成前也互不覆盖");
}

test(
  "conversation timeline loads newest history first, prepends bounded pages and never overlaps",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      await t.test(`${width}px`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 800 } });
        page.setDefaultTimeout(20_000);
        await page.addInitScript(() => {
          const NativeResizeObserver = window.ResizeObserver;
          const pending = new Map();
          window.__holdDepthMeasurements = false;
          window.__releaseDepthMeasurements = () => {
            window.__holdDepthMeasurements = false;
            for (const callback of pending.values()) callback();
            pending.clear();
          };
          window.ResizeObserver = class {
            constructor(callback) {
              this.native = new NativeResizeObserver((entries) => {
                if (window.__holdDepthMeasurements)
                  pending.set(this, () => callback(entries, this));
                else callback(entries, this);
              });
            }
            observe(...args) {
              this.native.observe(...args);
            }
            unobserve(...args) {
              this.native.unobserve(...args);
            }
            disconnect() {
              pending.delete(this);
              this.native.disconnect();
            }
          };
        });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text());
        });
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?timelineDepth`,
          { timeout: 60_000 },
        );
        const timeline = page.locator('[data-v4-timeline-scroll="true"]');
        await timeline.waitFor();
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-v4-timeline-scroll="true"]')
              ?.getAttribute("data-window-row-count") === "60",
        );
        await nextPaint(page);
        assert.equal(
          await timeline.getAttribute("data-window-row-count"),
          "60",
          "首屏不能为了问题目录加载全量历史",
        );
        assert.equal(
          await page.evaluate(() => globalThis.__timelineDepthFixture.state().requests),
          0,
        );
        await assertNoTurnOverlap(page);

        const scrollbarCheck = await timeline.evaluate((element) => {
          const style = getComputedStyle(element);
          // Playwright headless Chromium 默认带 --hide-scrollbars，仅对 scrollbar-gutter: stable
          // 保留自定义滚动条的真实布局宽度（与时间线容器一致），借此精确验证 6px 细轨已生效。
          const probe = document.createElement("div");
          probe.className = "lcode-panel-scroll lcode-panel-scroll-card";
          probe.style.cssText =
            "position:fixed;top:0;left:0;width:120px;height:80px;overflow-y:auto;scrollbar-gutter:stable;visibility:hidden;pointer-events:none;";
          const inner = document.createElement("div");
          inner.style.height = "240px";
          probe.appendChild(inner);
          document.body.appendChild(probe);
          const panelStyle = getComputedStyle(probe);
          const panelScrollbarColor = panelStyle.scrollbarColor;
          const panelScrollbarWidthProp = panelStyle.scrollbarWidth;
          const panelScrollbarPx = probe.offsetWidth - probe.clientWidth;
          probe.remove();
          return {
            supportsWebkitScrollbar: CSS.supports("selector(::-webkit-scrollbar)"),
            timelineScrollbarColor: style.scrollbarColor,
            timelineScrollbarWidthProp: style.scrollbarWidth,
            timelineScrollbarPx: element.offsetWidth - element.clientWidth,
            panelScrollbarColor,
            panelScrollbarWidthProp,
            panelScrollbarPx,
          };
        });
        assert.deepEqual(
          scrollbarCheck,
          {
            supportsWebkitScrollbar: true,
            timelineScrollbarColor: "auto",
            timelineScrollbarWidthProp: "auto",
            timelineScrollbarPx: 8,
            panelScrollbarColor: "auto",
            panelScrollbarWidthProp: "auto",
            panelScrollbarPx: 6,
          },
          "Chromium 应启用自定义细滚动条（时间线 8px / 状态面板 6px），不得被 scrollbar-color 回退为 15px 经典粗滚动条",
        );

        await page.evaluate(() => {
          window.__holdDepthMeasurements = true;
          globalThis.__timelineDepthFixture.resizeRows();
        });
        await page
          .getByText(/Measurement growth/)
          .first()
          .waitFor();
        await nextPaint(page);
        await assertNoTurnOverlap(page);
        await page.evaluate(() => window.__releaseDepthMeasurements());
        await nextPaint(page);

        await page.evaluate(() => globalThis.__timelineDepthFixture.holdNextPage());
        await timeline.hover();
        await page.mouse.wheel(0, -100_000);
        await page.waitForFunction(() => globalThis.__timelineDepthFixture.state().loadingOlder);
        await page.waitForFunction(
          () => document.querySelector("[data-v4-timeline-scroll]").scrollTop < 2,
        );
        // 请求发出后继续滚动，响应到达时必须保留最新视口，不能恢复到发请求的起点。
        await page.mouse.wheel(0, 520);
        await page.waitForFunction(
          () => document.querySelector("[data-v4-timeline-scroll]").scrollTop > 400,
        );
        await nextPaint(page);
        assert.deepEqual(await page.evaluate(() => globalThis.__timelineDepthFixture.state()), {
          visibleCount: 60,
          requests: 1,
          loadingOlder: true,
        });
        const anchor = await timeline.evaluate((element) => {
          const root = element.getBoundingClientRect();
          const turn = [...element.querySelectorAll("[data-v4-turn-unit]")].find(
            (node) => node.getBoundingClientRect().bottom > root.top + 1,
          );
          return { id: turn.dataset.turnId, top: turn.getBoundingClientRect().top - root.top };
        });
        await page.evaluate(() => globalThis.__timelineDepthFixture.releasePage());
        await page.waitForFunction(
          () => globalThis.__timelineDepthFixture.state().visibleCount >= 120,
        );
        await nextPaint(page);
        const anchoredTop = await page
          .locator(`[data-v4-turn-unit][data-turn-id="${anchor.id}"]`)
          .evaluate(
            (element) =>
              element.getBoundingClientRect().top -
              element.closest("[data-v4-timeline-scroll]").getBoundingClientRect().top,
          );
        assert.ok(Math.abs(anchoredTop - anchor.top) < 2, JSON.stringify({ anchor, anchoredTop }));
        assert.deepEqual(await page.evaluate(() => globalThis.__timelineDepthFixture.state()), {
          visibleCount: 120,
          requests: 1,
          loadingOlder: false,
        });
        await assertNoTurnOverlap(page);
        for (const expected of [180, 240, 300, 336]) {
          await page.mouse.wheel(0, -100_000);
          await page.waitForFunction(
            (count) => globalThis.__timelineDepthFixture.state().visibleCount >= count,
            expected,
          );
          await assertNoTurnOverlap(page);
        }
        assert.deepEqual(
          await page.evaluate(() => globalThis.__timelineDepthFixture.pageSizes()),
          [60, 60, 60, 60, 60],
        );

        for (const operation of ["resizeRows", "switchSession", "retry"]) {
          await page.evaluate((action) => globalThis.__timelineDepthFixture[action](), operation);
          await page.waitForFunction(
            () =>
              document
                .querySelector('[data-v4-timeline-scroll="true"]')
                ?.getAttribute("data-render-unit-count") === "84",
          );
          await page.evaluate(
            () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          );
        }
        // 回归：延迟 ResizeObserver 期间切入高/短混排 34 轮会话（含 1000px 视口高度），
        // 宏任务定时器与 rAF 必须保持畅通，不能发生微任务饥饿或贴底区间死循环。
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate(() => {
          window.__holdDepthMeasurements = true;
          globalThis.__timelineDepthFixture.enterMixedOscillationSession();
        });
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-v4-timeline-scroll="true"]')
              ?.getAttribute("data-render-unit-count") === "34",
        );
        const heartbeat = await page.evaluate(async () => {
          const startedAt = performance.now();
          let timers = 0;
          for (let index = 0; index < 4; index += 1) {
            await new Promise((resolve) => setTimeout(resolve, 10));
            timers += 1;
          }
          await new Promise((resolve) => requestAnimationFrame(() => resolve()));
          return { timers, elapsedMs: performance.now() - startedAt };
        });
        assert.equal(heartbeat.timers, 4, "延迟测高期间宏任务事件循环不得被微任务饿死");
        assert.ok(heartbeat.elapsedMs < 2_000, `事件循环响应超时: ${JSON.stringify(heartbeat)}`);
        await assertNoTurnOverlap(page);
        await page.evaluate(() => window.__releaseDepthMeasurements());
        await nextPaint(page);
        const mixedScrollState = await timeline.evaluate((element) => ({
          scrollTop: element.scrollTop,
          maxScrollTop: Math.max(0, element.scrollHeight - element.clientHeight),
        }));
        assert.ok(
          mixedScrollState.maxScrollTop - mixedScrollState.scrollTop <= 48,
          `释放测高后应稳定贴底: ${JSON.stringify(mixedScrollState)}`,
        );
        await assertNoTurnOverlap(page);
        await page.evaluate(() => globalThis.__timelineDepthFixture.leaveMixedOscillationSession());
        await page.setViewportSize({ width, height: 800 });
        await nextPaint(page);

        // 验证离散鼠标滚轮单格（-100px）经阻尼收敛至约 55px，避免单格跳幅过大。
        if (width === 1280) {
          await timeline.hover();
          const beforeDiscreteWheel = await timeline.evaluate((element) => element.scrollTop);
          await page.mouse.wheel(0, -100);
          await page.waitForTimeout(240);
          const afterDiscreteWheel = await timeline.evaluate((element) => element.scrollTop);
          const wheelDelta = beforeDiscreteWheel - afterDiscreteWheel;
          assert.ok(
            wheelDelta >= 40 && wheelDelta <= 70,
            `离散滚轮 -100px 应阻尼至 ~55px，实际位移=${wheelDelta} (${beforeDiscreteWheel} -> ${afterDiscreteWheel})`,
          );
        }

        await page.evaluate(() => globalThis.__timelineDepthFixture.resetHistory());
        await page.waitForFunction(
          () => globalThis.__timelineDepthFixture.state().visibleCount === 60,
        );
        await page.evaluate(() => globalThis.__timelineDepthFixture.findAll());
        await page.waitForFunction(
          () => globalThis.__timelineDepthFixture.state().visibleCount === 336,
        );
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="timeline-depth-find-count"]')?.textContent ===
            "84",
        );
        assert.deepEqual(errors, []);
        assert.ok(await page.locator('[data-v4-turn-unit="true"]').count());
        await page.close();
      });
    }
  },
);
