import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function openTabFixture(browser, port, width) {
  const page = await browser.newPage({ viewport: { width, height: 850 } });
  page.setDefaultTimeout(10000);
  await page.goto(`http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  await page.waitForFunction(() => window.__sideRecovery?.metrics().subscribeAttempts === 1);
  await page.evaluate(() => window.__sideRecovery.ready());
  await page.waitForFunction(() => window.__sideRecovery.metrics().path);
  return page;
}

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
