import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "global provider choices follow the live registry through creation, rename and deletion",
  { timeout: 120000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, [], diagnostics()));
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/provider-management.html?liveProviders=1`,
    );
    await page.getByRole("button", { name: "全局上下文与隐私", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "全局上下文与隐私", exact: true });
    const provider = dialog.getByRole("combobox", { name: "供应商", exact: true });
    await dialog.getByTestId("provider-request-observation").first().waitFor();
    await provider.click();
    assert.equal(
      await page.getByRole("option", { name: "oauth:fixture", exact: true }).count(),
      0,
      "orphan usage cannot become a current provider option",
    );
    await page.getByRole("option", { name: /Test Provider/u }).waitFor();
    await page.keyboard.press("Escape");
    const created = await page.evaluate(() =>
      window.__providerManagement.createProvider("Dynamic API"),
    );
    const id = created.providerId;
    assert.ok(id);
    await provider.click();
    await page
      .locator(`[role="option"][data-provider-id="${id}"]`)
      .getByText("Dynamic API", { exact: true })
      .waitFor();
    await page.locator(`[role="option"][data-provider-id="${id}"]`).click();
    await dialog.getByText("暂无可用请求记录", { exact: true }).waitFor();
    assert.match(await provider.innerText(), /Dynamic API/u);
    const beforeRename = await page.evaluate(() => window.__providerManagement.reads());
    await page.evaluate((id) => window.__providerManagement.renameProvider(id, "Renamed API"), id);
    await provider.getByText("Renamed API", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => window.__providerManagement.reads()),
      beforeRename,
      "renaming keeps the same usage query identity",
    );
    await mkdir(".tmp/provider-management", { recursive: true });
    await provider.click();
    await page
      .getByRole("listbox")
      .screenshot({ path: ".tmp/provider-management/live-provider-options.png" });
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.__providerManagement.deferNextUsage());
    await dialog.getByRole("combobox", { name: "时间范围", exact: true }).click();
    await page.getByRole("option", { name: "近 24 小时", exact: true }).click();
    await page.waitForFunction(
      (before) => window.__providerManagement.reads() > before,
      beforeRename,
    );
    await page.evaluate((id) => window.__providerManagement.deleteProvider(id), id);
    await provider.getByText("所有供应商与 API", { exact: true }).waitFor();
    await dialog.getByTestId("provider-request-observation").first().waitFor();
    await page.evaluate(() => window.__providerManagement.releaseUsage());
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(
      await dialog.getByTestId("provider-request-observation").count(),
      2,
      "late deleted-provider response cannot replace all-provider history",
    );
    const recreated = await page.evaluate(() =>
      window.__providerManagement.createProvider("Recreated API"),
    );
    assert.equal(recreated.providerId, id, "fixture reuses the deleted ID");
    assert.match(
      await provider.innerText(),
      /所有供应商与 API/u,
      "recreated IDs do not resurrect old selection",
    );
    await provider.click();
    await page
      .locator(`[role="option"][data-provider-id="${id}"]`)
      .getByText("Recreated API", { exact: true })
      .waitFor();
    await page.keyboard.press("Escape");
    await page.evaluate(async (id) => {
      await window.__providerManagement.deleteProvider(id);
      await window.__providerManagement.deleteProvider("test");
    }, id);
    await provider.click();
    await page.waitForFunction(
      () => document.querySelectorAll('[role="listbox"] [role="option"]').length === 1,
    );
    assert.equal(
      await page.getByRole("option").count(),
      1,
      "empty current catalog cannot be repopulated from usage history",
    );
    await page.keyboard.press("Escape");
    assert.equal(
      await dialog.getByTestId("provider-request-observation").count(),
      2,
      "deleting configuration retains historical usage",
    );
  },
);

test(
  "provider privacy cards and policy share conversation observations and refresh",
  { timeout: 120000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, [], diagnostics()));
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/provider-management.html?observations=1&theme=sepia-light`,
    );
    await page.getByRole("tab", { name: "上下文与隐私", exact: true }).click();
    const panel = page.getByTestId("provider-policy-panel");
    const cards = panel.getByTestId("provider-request-observation");
    await cards.first().waitFor();
    assert.equal(
      await cards.count(),
      4,
      "unknown context remains visible; auxiliary requests excluded",
    );
    const main = panel.locator('[data-request-id="protected-main"]');
    assert.match(await main.innerText(), /已脱敏/u);
    assert.match(await main.innerText(), /58/u);
    assert.match(await main.innerText(), /133,124/u);
    assert.match(await main.innerText(), /\+2,456/u);
    assert.match(
      await panel.locator('[data-request-id="zero-main"]').innerText(),
      /本次检查未命中/u,
    );
    assert.match(
      await panel.locator('[data-request-id="unknown-main"]').innerText(),
      /无隐私执行记录/u,
    );
    assert.match(await panel.locator('[data-request-id="unknown-main"]').innerText(), /未知/u);
    const privacy = panel.getByTestId("provider-policy-privacy");
    await privacy.getByText("58", { exact: true }).waitFor();
    await mkdir(".tmp/provider-management", { recursive: true });
    await cards
      .first()
      .locator("..")
      .screenshot({ path: ".tmp/provider-management/privacy-observations-desktop.png" });
    await page.setViewportSize({ width: 320, height: 900 });
    assert.ok(await panel.evaluate((v) => v.scrollWidth <= v.clientWidth), "320px panel fits");
    for (const card of await cards.all())
      assert.ok(await card.evaluate((v) => v.scrollWidth <= v.clientWidth));
    await main.screenshot({ path: ".tmp/provider-management/privacy-observations-mobile.png" });
    await page.setViewportSize({ width: 1280, height: 1100 });
    const before = await page.evaluate(() => window.__providerManagement.reads());
    await page.evaluate(() => window.__providerManagement.advanceObservation());
    await panel.getByRole("button", { name: "刷新用量", exact: true }).click();
    await main.getByText("73", { exact: true }).waitFor();
    await privacy.getByText("73", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__providerManagement.reads()), before + 1);
    await page.evaluate(() => window.__providerManagement.advanceObservation());
    await panel.getByRole("button", { name: "刷新用量", exact: true }).click();
    await privacy.getByText("本次检查未命中", { exact: true }).waitFor();
    assert.equal(
      await privacy.getByText("73", { exact: true }).count(),
      0,
      "real zero is not replaced with an older hit",
    );
    const session = panel.getByRole("combobox", { name: "选择会话", exact: true });
    await session.click();
    await page.locator('[role="option"][data-session-id="fixture-other-session"]').click();
    assert.equal(await cards.count(), 1);
    await privacy.getByText("5", { exact: true }).waitFor();
    assert.match(await cards.first().innerText(), /-1,100 B/u);
    assert.equal(
      await page.evaluate(() => window.__providerManagement.reads()),
      before + 2,
      "session selection is a projection",
    );
    await session.click();
    await page.getByRole("option", { name: "全部会话（独立采样）", exact: true }).click();
  },
);

test(
  "all-session samples remain visible and session choices describe the sampled history",
  { timeout: 120000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, [], diagnostics()));
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/provider-management.html?observations=1&theme=sepia-light`,
    );
    await page.getByRole("tab", { name: "上下文与隐私", exact: true }).click();
    const panel = page.getByTestId("provider-policy-panel");
    const chart = panel.locator('[data-slot="chart"]');
    await chart.locator(".recharts-line-dots circle").first().waitFor({ state: "attached" });
    const dots = await chart.locator(".recharts-line-dots circle").evaluateAll((values) =>
      values.map((v) => ({
        fill: getComputedStyle(v).fill,
        stroke: getComputedStyle(v).stroke,
        strokeOpacity: getComputedStyle(v).strokeOpacity,
        fillOpacity: getComputedStyle(v).fillOpacity,
      })),
    );
    assert.ok(dots.length > 0);
    assert.ok(
      dots.every((dot) => dot.fill !== "rgb(255, 255, 255)" && dot.fill !== "none"),
      "independent samples must have themed fills, not invisible white defaults",
    );
    assert.ok(dots.every((dot) => dot.strokeOpacity === "1" && dot.fillOpacity === "1"));
    assert.equal(
      new Set(dots.map((dot) => dot.fill)).size,
      3,
      "used, threshold and capacity have distinct colors",
    );
    const curves = await chart
      .locator(".recharts-line-curve")
      .evaluateAll((values) => values.map((v) => getComputedStyle(v).strokeOpacity));
    assert.ok(
      curves.every((opacity) => opacity === "0"),
      "independent sessions are not joined by lines",
    );
    const summary = panel.getByTestId("provider-context-sample-summary");
    assert.match(await summary.innerText(), /2.*采样会话.*3.*图表点.*1.*上下文未知/u);
    const session = panel.getByRole("combobox", { name: "选择会话", exact: true });
    await session.click();
    const option = page.locator('[role="option"][data-session-id="fixture-other-session"]');
    await option.waitFor();
    assert.match(await option.innerText(), /1.*次采样请求/u);
    assert.match(await option.innerText(), /fixture-other-session/u);
    await option.click();
    assert.ok(
      !(await session.innerText()).includes("fixture-other-session"),
      "closed selector uses the readable label",
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll('[data-slot="chart"] .recharts-line-dots circle').length === 2,
    );
    assert.equal(await panel.getByTestId("provider-request-observation").count(), 1);
    await session.click();
    await page.getByRole("option", { name: "全部会话（独立采样）", exact: true }).click();
    await panel.locator('[data-request-id="protected-main"]').waitFor();
    await mkdir(".tmp/provider-management", { recursive: true });
    await chart.screenshot({ path: ".tmp/provider-management/context-all-sessions.png" });
    await session.click();
    await page
      .getByRole("listbox")
      .screenshot({ path: ".tmp/provider-management/context-session-choices.png" });
    await page.keyboard.press("Escape");
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/provider-management.html?observations=1&unknownContext=1&theme=sepia-light`,
    );
    await page.getByRole("tab", { name: "上下文与隐私", exact: true }).click();
    await panel
      .getByText("本批请求未记录上下文 Token；下方仍显示请求与隐私统计。", { exact: true })
      .waitFor();
    assert.equal(await panel.getByTestId("provider-request-observation").count(), 4);
    assert.match(await summary.innerText(), /2.*采样会话.*0.*图表点.*4.*上下文未知/u);
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/provider-management.html?observations=1&usageUnavailable=1`,
    );
    await page.getByRole("tab", { name: "上下文与隐私", exact: true }).click();
    await panel
      .getByText("当前数据源不可用。打开工作区后可读取调用记录。", { exact: true })
      .first()
      .waitFor();
    assert.equal(await summary.count(), 0, "unavailable usage is not presented as zero samples");
    assert.equal(await panel.getByTestId("provider-request-observation").count(), 0);
  },
);
