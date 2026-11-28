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
