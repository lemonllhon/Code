import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";
import { resizeCases } from "./fixtures/side-pane-resize-cases.mjs";

async function openTabFixture(browser, port, width, search = "") {
  const page = await browser.newPage({ viewport: { width, height: 850 } });
  page.setDefaultTimeout(10000);
  await page.goto(`http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html${search}`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  await page.waitForFunction(() => window.__sideRecovery?.metrics().subscribeAttempts === 1);
  await page.evaluate(() => window.__sideRecovery.ready());
  await page.waitForFunction(() => window.__sideRecovery.metrics().path);
  return page;
}

test("右栏拖动只移动指示线，松手才调整会话和预览并保留内容", { timeout: 180000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await openTabFixture(browser, port, 1280, "?resize-preview");
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const group = page.locator("[data-workspace-body-group]");
  const handle = group.locator("[data-workspace-side-pane-resize-handle]");
  const overlay = group.locator("[data-resize-preview]");
  const widths = () =>
    group.evaluate((root) =>
      Array.from(
        root.querySelectorAll(":scope > [data-panel]"),
        (el) => el.getBoundingClientRect().width,
      ),
    );
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  try {
    for (const { selector, dataBase64, ...source } of await resizeCases()) {
      await t.test(source.title, async () => {
        if (source.title === "plan") {
          await page.getByRole("button", { name: "打开计划 A 和 B", exact: true }).click();
        } else if (source.title === "git") {
          await page.getByRole("button", { name: "审查", exact: true }).first().click();
        } else if (source.title === "terminal") {
          await page.evaluate(() => window.__sideRecovery.openTerminal());
          await page.waitForFunction(
            () => window.__sideRecovery.terminalCounters.terminalCreate > 0,
          );
        } else {
          await page.evaluate(
            ({ source, dataBase64 }) => {
              const path = "/fixture/" + source.title;
              if (dataBase64)
                window.__sideRecovery.previewFiles.set(path, {
                  dataBase64,
                  mediaType: source.mediaType,
                });
              window.__sideRecovery.openPreview({ ...source, path });
            },
            { source, dataBase64 },
          );
        }
        const content = group.locator("[data-side-pane-dock-slot]").locator(selector).first();
        await content.waitFor();
        if (source.title.endsWith(".xlsx")) await content.click();
        await page.waitForFunction(() => {
          const panel = document.querySelector("[data-workspace-side-pane-panel]");
          return (
            panel.clientWidth >= 240 &&
            panel.getAnimations().length === 0 &&
            !document.querySelector("[data-workspace-side-frame]").style.width
          );
        });
        if (source.kind === "audio") {
          await page.waitForFunction(() => document.querySelector("audio")?.readyState >= 1);
          await content.evaluate((el) => {
            el.currentTime = 0.4;
          });
        }
        await settle();
        const node = await content.elementHandle();
        const terminalSizes = await page.evaluate(
          () => window.__sideRecovery.terminalResizes.length,
        );
        const reads = await page.evaluate(() => window.__sideRecovery.metrics().reads);
        // 用布局组的真实尺寸变化做断言，不把固定机器的帧耗时写进测试。
        const changes = await group.evaluateHandle((root) => {
          const panels = [...root.querySelectorAll(":scope > [data-panel]")];
          const sizes = () => panels.map((panel) => panel.clientWidth).join(",");
          const log = [sizes()];
          const observer = new ResizeObserver(() => {
            if (log.at(-1) !== sizes()) log.push(sizes());
          });
          panels.forEach((panel) => observer.observe(panel));
          return { log, observer };
        });
        const before = await widths();
        const rect = await handle.boundingBox();
        const center = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        // HTML 从会话一侧扩大的命中区开始，SVG 从实际手柄开始。
        const x = source.title.endsWith(".html") ? center - 4 : center;
        const sandbox = source.title.endsWith(".html") || source.title.endsWith(".svg");
        const dx = sandbox || before[1] >= 520 ? 96 : -96;
        await page.mouse.move(x, y);
        await page.mouse.down();
        try {
          for (const offset of [dx / 2, dx]) {
            // 第一次移动直接落进沙箱，验证 iframe 不会吞掉移动和释放。
            await page.mouse.move(x + offset, y, { steps: sandbox ? 1 : 6 });
            await settle();
            assert.deepEqual(await widths(), before, "drag must not resize either column");
            const line = await overlay.locator("[data-separator-overlay]").boundingBox();
            assert.ok(
              line && line.width === 2 && Math.abs(line.x + line.width / 2 - center - offset) < 1,
              JSON.stringify({ center, offset, line }),
            );
            assert.equal(await changes.evaluate(({ log }) => log.length), 1);
            assert.ok(await node.evaluate((el) => el.isConnected));
            if (source.title === "terminal") {
              assert.equal(
                await page.evaluate(() => window.__sideRecovery.terminalResizes.length),
                terminalSizes,
              );
            }
          }
        } finally {
          await page.mouse.up();
        }
        await settle();
        assert.equal(await overlay.count(), 0);
        const after = await widths();
        assert.ok(Math.abs(after[0] - before[0] - dx) < 1);
        assert.ok(Math.abs(after[1] - before[1] + dx) < 1);
        assert.equal(
          await changes.evaluate(({ log, observer }) => {
            observer.disconnect();
            return log.length;
          }),
          2,
        );
        await changes.dispose();
        if (source.title === "terminal") {
          await page.waitForFunction(
            (count) => window.__sideRecovery.terminalResizes.length > count,
            terminalSizes,
          );
          const counts = await page.evaluate(() => window.__sideRecovery.terminalCounters);
          assert.equal(counts.terminalCreate, 1);
          assert.equal(counts.terminalDispose, 0);
        }
        if (source.title.endsWith(".docx") || source.title.endsWith(".pptx")) {
          // 模拟宿主更新回调，已打开的文档不能因链接回调变化而重新解析。
          await page.evaluate(() => window.__sideRecovery.refresh());
          await settle();
        }
        assert.ok(
          await content.evaluate((el, original) => el === original, node),
          "preview was rebuilt",
        );
        assert.deepEqual(await page.evaluate(() => window.__sideRecovery.metrics().reads), reads);
        if (source.title.endsWith(".xlsx"))
          assert.equal(await content.getAttribute("aria-selected"), "true");
        if (source.kind === "audio")
          assert.ok((await content.evaluate((el) => el.currentTime)) > 0.3);
        await node.dispose();
      });
    }
    const before = await widths();
    await handle.press("ArrowRight");
    await settle();
    assert.ok((await widths())[0] > before[0]);
    assert.equal(await overlay.count(), 0);
    const handleBox = await handle.boundingBox();
    const x = handleBox.x + handleBox.width / 2;
    const y = handleBox.y + handleBox.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 50, y, { steps: 5 });
    await overlay.waitFor();
    await handle.dispatchEvent("pointercancel", { pointerId: 1 });
    await overlay.waitFor({ state: "detached" });
    await page.mouse.up();
    await page.setViewportSize({ width: 390, height: 850 });
    await handle.waitFor({ state: "detached" });
    await page.locator('[data-plan-detail-tool-call-id="plan-B"]').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("同名标签可逐项键盘选择，关闭记录保留来源并可搜索恢复", { timeout: 180000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  await mkdir(".artifacts/right-pane-tabs", { recursive: true });
  for (const width of [1280, 390]) {
    await t.test(`${width}px`, async () => {
      const page = await openTabFixture(browser, port, width);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.getByRole("button", { name: "打开计划 A 和 B", exact: true }).click();
        const search = page.getByRole("button", { name: "搜索标签页", exact: true }).first();
        const menu = page.locator('[data-slot="popover-content"]');
        const input = menu.locator("[cmdk-input]");
        const items = menu.locator("[cmdk-item]");
        await search.click();
        await items.last().waitFor();
        assert.equal(await menu.locator('[cmdk-item][data-selected="true"]').count(), 1);
        await page.screenshot({
          path: `.artifacts/right-pane-tabs/overview-${width}.png`,
          animations: "disabled",
        });
        const first = await menu.locator('[cmdk-item][data-selected="true"]').getAttribute("id");
        await input.press("ArrowDown");
        const second = await menu.locator('[cmdk-item][data-selected="true"]').getAttribute("id");
        assert.notEqual(second, first);
        assert.equal(await menu.locator('[cmdk-item][data-selected="true"]').count(), 1);
        await input.press("ArrowUp");
        assert.equal(
          await menu.locator('[cmdk-item][data-selected="true"]').getAttribute("id"),
          first,
        );
        await input.press("Enter");
        await page.locator('[data-plan-detail-tool-call-id="plan-A"]').waitFor();
        await search.click();
        await input.fill("Plan B");
        await page.waitForFunction(() => document.querySelectorAll("[cmdk-item]").length === 1);
        assert.match(await items.first().innerText(), /Plan B/);
        await input.press("Enter");
        await page.locator('[data-plan-detail-tool-call-id="plan-B"]').waitFor();
        await page
          .locator('[data-side-pane-tab-id][aria-selected="true"]')
          .getByRole("button")
          .click();
        await search.click();
        await input.fill("Plan B");
        await items.first().waitFor();
        assert.match(await items.first().getAttribute("data-value"), /^closed:/);
        await input.press("Enter");
        await page.locator('[data-plan-detail-tool-call-id="plan-B"]').waitFor();
        assert.equal(await page.locator("[data-side-pane-tab-id]").count(), 2);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
  }
});

test("同名文件在概览和悬停提示展示各自路径", { timeout: 180000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await openTabFixture(browser, port, 1280);
  try {
    await page.evaluate(() => {
      window.__sideRecovery.openFile("/fixture/src/fixture.txt");
      window.__sideRecovery.openFile("/fixture/docs/fixture.txt");
    });
    const tabs = page.locator("[data-side-pane-tab-id]");
    await tabs.last().waitFor();
    await tabs.last().hover();
    await page.getByRole("tooltip").filter({ hasText: "/fixture/docs/fixture.txt" }).waitFor();
    await page.getByRole("button", { name: "搜索标签页", exact: true }).first().click();
    const menu = page.locator('[data-slot="popover-content"]');
    assert.match(await menu.innerText(), /\/fixture\/src\/fixture.txt/);
    assert.match(await menu.innerText(), /\/fixture\/docs\/fixture.txt/);
    await menu.locator("[cmdk-input]").fill("src/fixture");
    await page.waitForFunction(() => document.querySelectorAll("[cmdk-item]").length === 1);
    assert.match(await menu.locator("[cmdk-item]").innerText(), /\/fixture\/src\/fixture.txt/);
    await menu.locator("[cmdk-input]").press("Enter");
    assert.equal(await tabs.first().getAttribute("aria-selected"), "true");
  } finally {
    await page.close();
  }
});

test("拥挤标签在缩窄后保持当前项可见，并允许手动查看其他标签", { timeout: 180000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await openTabFixture(browser, port, 1280);
  const geometry = () =>
    page.evaluate(() => {
      const viewport = document.querySelector("[data-side-pane-tabs-viewport]");
      const active = document.querySelector('[data-side-pane-tab-id][aria-selected="true"]');
      const inactive = document.querySelector('[data-side-pane-tab-id][aria-selected="false"]');
      const bounds = viewport.getBoundingClientRect();
      const rect = active.getBoundingClientRect();
      return {
        visible: rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1,
        activeWidth: rect.width,
        inactiveWidth: inactive.getBoundingClientRect().width,
        scrollLeft: viewport.scrollLeft,
        viewportWidth: bounds.width,
      };
    });
  try {
    await page.getByRole("button", { name: "打开计划 A 和 B", exact: true }).click();
    await page.evaluate(() => {
      for (let i = 0; i < 10; i++) window.__sideRecovery.createSide(`resize-${i}`);
    });
    const tabs = page.locator("[data-side-pane-tab-id]");
    await page.waitForFunction(
      () => document.querySelectorAll("[data-side-pane-tab-id]").length === 12,
    );
    await tabs.last().click();
    await tabs.last().scrollIntoViewIfNeeded();
    await page.setViewportSize({ width: 900, height: 850 });
    await page.waitForFunction(() => {
      const bounds = document
        .querySelector("[data-side-pane-tabs-viewport]")
        .getBoundingClientRect();
      const rect = document
        .querySelector('[data-side-pane-tab-id][aria-selected="true"]')
        .getBoundingClientRect();
      return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
    });
    const resized = await geometry();
    assert.ok(resized.activeWidth >= 119, JSON.stringify(resized));
    assert.ok(resized.activeWidth > resized.inactiveWidth, JSON.stringify(resized));
    // 真实拖动面板边界不能只依赖 window.resize；重新展开后也必须绑定当前 DOM。
    const handle = await page.getByRole("separator").first().boundingBox();
    assert.ok(handle);
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + 80, handle.y + handle.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    await page.waitForFunction(() => {
      const bounds = document
        .querySelector("[data-side-pane-tabs-viewport]")
        .getBoundingClientRect();
      const rect = document
        .querySelector('[data-side-pane-tab-id][aria-selected="true"]')
        .getBoundingClientRect();
      return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
    });
    assert.ok((await geometry()).viewportWidth < resized.viewportWidth);
    await page.evaluate(() => window.__sideRecovery.collapse());
    await page.evaluate(() => window.__sideRecovery.toggle());
    await page.setViewportSize({ width: 950, height: 850 });
    await page.waitForFunction(() => {
      const bounds = document
        .querySelector("[data-side-pane-tabs-viewport]")
        .getBoundingClientRect();
      const rect = document
        .querySelector('[data-side-pane-tab-id][aria-selected="true"]')
        .getBoundingClientRect();
      return bounds.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
    });
    await page
      .locator("[data-side-pane-tabs-viewport]")
      .evaluate((node) => node.scrollTo({ left: 0 }));
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal((await geometry()).scrollLeft, 0);
    assert.equal((await geometry()).visible, false);
    await tabs.first().click();
    assert.equal((await geometry()).visible, true);
    await page
      .locator("[data-side-pane-tabs-viewport]")
      .evaluate((node) => (node.style.maxWidth = "100px"));
    await page.waitForFunction(() => {
      const active = document.querySelector('[data-side-pane-tab-id][aria-selected="true"]');
      return active.getBoundingClientRect().width <= 101;
    });
    assert.equal((await geometry()).visible, true);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
  } finally {
    await page.close();
  }
});
