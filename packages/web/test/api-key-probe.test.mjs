import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const entryCopy = {
  "zh-CN": {
    empty: "至少添加一个 API Key。",
    add: "添加 Key",
    methods: "添加方式",
    bulk: "批量导入",
    input: "粘贴 API Key 或 JSON",
    apply: "导入到列表",
    remove: "删除",
    removeAll: "删除全部",
    save: "保存",
    cancel: "取消",
  },
  "en-US": {
    empty: "Add at least one API key.",
    add: "Add key",
    methods: "Add options",
    bulk: "Bulk import",
    input: "Paste API keys or JSON",
    apply: "Import to list",
    remove: "Delete",
    removeAll: "Delete all",
    save: "Save",
    cancel: "Cancel",
  },
};

test(
  "empty API key entry supports click, Enter and Space, and returns after the last deletion",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/api-key-probe.html?count=0`);
    const dialog = page.getByRole("dialog");
    const button = (name) => dialog.getByRole("button", { name, exact: true });
    const empty = button(entryCopy["zh-CN"].empty);
    await empty.waitFor();
    assert.equal(await button(entryCopy["zh-CN"].add).count(), 0);
    assert.equal(await button(entryCopy["zh-CN"].methods).count(), 0);
    assert.equal(await button(entryCopy["zh-CN"].bulk).count(), 0);
    await empty.click();
    assert.equal(await dialog.locator("[data-api-key-row]").count(), 1);
    assert.equal(await button(entryCopy["zh-CN"].add).count(), 1);
    assert.equal(await button(entryCopy["zh-CN"].methods).count(), 1);
    await button(entryCopy["zh-CN"].remove).click();
    await empty.waitFor();
    await empty.press("Enter");
    assert.equal(await dialog.locator("[data-api-key-row]").count(), 1);
    await button(entryCopy["zh-CN"].remove).click();
    await empty.waitFor();
    await empty.press("Space");
    assert.equal(await dialog.locator("[data-api-key-row]").count(), 1);
    await button(entryCopy["zh-CN"].add).click();
    assert.equal(await dialog.locator("[data-api-key-row]").count(), 2);
    await button(entryCopy["zh-CN"].removeAll).click();
    await empty.waitFor();
    assert.equal(await button(entryCopy["zh-CN"].add).count(), 0);
    assert.equal(await button(entryCopy["zh-CN"].methods).count(), 0);
    await button(entryCopy["zh-CN"].cancel).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__keyProbe.saves()), 0);
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await empty.waitFor();
    assert.deepEqual(errors, []);
  },
);

for (const [locale, theme, viewport] of [
  ["zh-CN", "zai-dark", { width: 1280, height: 900 }],
  ["en-US", "zai-light", { width: 375, height: 812 }],
]) {
  test(
    `combined API key button imports and saves the complete draft in ${locale} / ${theme}`,
    { timeout: 90_000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/api-key-probe.html?count=0&locale=${locale}`,
      );
      await page.evaluate((theme) => {
        document.documentElement.className = `${theme === "zai-dark" ? "dark " : ""}theme-${theme}`;
      }, theme);
      const labels = entryCopy[locale];
      const dialog = page.getByRole("dialog");
      const button = (name) => dialog.getByRole("button", { name, exact: true });
      await button(labels.empty).click();
      await dialog.getByLabel("API Key 1", { exact: true }).fill("fixture-first");
      assert.equal(await button(labels.bulk).count(), 0, "bulk import shares the add button");
      const methods = button(labels.methods);
      await methods.press("ArrowDown");
      const bulk = page.getByRole("menuitem", { name: labels.bulk, exact: true });
      await bulk.waitFor();
      assert.equal(
        await page.locator("[data-api-key-row]").count(),
        1,
        "opening the menu must not add a row",
      );
      await bulk.press("Enter");
      const input = dialog.getByRole("textbox", { name: labels.input, exact: true });
      await input.waitFor();
      await input.fill("fixture-second\nfixture-third\nfixture-first");
      await button(labels.apply).click();
      await dialog.locator("[data-api-key-row]").nth(2).waitFor();
      assert.equal(await dialog.locator("[data-api-key-row]").count(), 3);
      assert.equal(await button(labels.add).isEnabled(), true);
      assert.equal(await methods.isEnabled(), true);
      await methods.click();
      await bulk.click();
      await input.waitFor({ state: "detached" });
      await button(labels.add).click();
      assert.equal(await dialog.locator("[data-api-key-row]").count(), 4);
      await dialog.getByLabel("API Key 4", { exact: true }).fill("fixture-fourth");
      const bounds = await dialog.boundingBox();
      assert.ok(
        bounds.x >= 0 && bounds.x + bounds.width <= viewport.width,
        "dialog stays inside the viewport",
      );
      assert.equal(
        await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth),
        true,
      );
      await button(labels.save).click();
      await dialog.waitFor({ state: "detached" });
      const saved = await page.evaluate(() => window.__keyProbe.saved());
      assert.deepEqual(
        saved.map((key) => key.apiKey),
        ["fixture-first", "fixture-second", "fixture-third", "fixture-fourth"],
      );
      assert.equal(new Set(saved.map((key) => key.id)).size, 4);
      assert.equal(await page.evaluate(() => window.__keyProbe.saves()), 1);
      await page.getByRole("button", { name: "Reopen", exact: true }).click();
      await dialog.locator("[data-api-key-row]").nth(3).waitFor();
      await button(labels.removeAll).click();
      await button(labels.empty).waitFor();
      assert.equal(await button(labels.methods).count(), 0);
      await button(labels.cancel).click();
      await dialog.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Reopen", exact: true }).click();
      await dialog.locator("[data-api-key-row]").nth(3).waitFor();
      assert.equal(await button(labels.add).isEnabled(), true);
      assert.deepEqual(errors, []);
    },
  );
}

test(
  "lazy 100k-key reads are closeable, preserve identities, and cannot save a failed or cancelled load",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/api-key-probe.html?lazy=1`);
    const dialog = page.getByRole("dialog");
    const button = (name) => dialog.getByRole("button", { name, exact: true });
    await page.waitForFunction(() => window.__keyProbe.loads() === 1);
    assert.equal(await button("保存").isDisabled(), true);
    assert.equal(await button("至少添加一个 API Key。").isDisabled(), true);
    assert.equal(await button("取消").isDisabled(), false);
    await button("取消").click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.evaluate(() => window.__keyProbe.releaseLoad());
    assert.equal(await page.locator("[data-api-key-row]").count(), 0);
    assert.equal(await page.evaluate(() => window.__keyProbe.saves()), 0);
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll("[data-api-key-row]").length === 25 &&
        !document.querySelector('[role="dialog"] button[aria-expanded]')?.disabled,
    );
    assert.match(await dialog.innerText(), /100000/);
    await button("末页").click();
    assert.equal(await dialog.getByRole("spinbutton").inputValue(), "4000");
    await button("保存").click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(
      await page.evaluate(() =>
        window.__keyProbe
          .saved()
          .every(
            (key, i) =>
              key.id === String(i) && key.label === `Key ${i}` && key.enabled === (i % 3 !== 1),
          ),
      ),
      true,
    );
    await page.evaluate(() => window.__keyProbe.failLoad(true));
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await dialog.getByRole("alert").waitFor();
    assert.match(await dialog.getByRole("alert").innerText(), /无法加载 API Key/);
    assert.doesNotMatch(await dialog.getByRole("alert").innerText(), /sensitive/);
    assert.equal(await button("保存").isDisabled(), true);
    assert.equal(await button("至少添加一个 API Key。").isDisabled(), true);
    await button("取消").click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__keyProbe.saved().length), 100_000);
    assert.deepEqual(errors, []);
  },
);

test(
  "100k-key checks remain pageable, stoppable and closeable, preserving only confirmed results",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    let mode = "hold";
    let requests = 0;
    let failed = 0;
    let partialReplies = 0;
    const waiting = [];
    const waitForRequests = (count) =>
      requests >= count
        ? Promise.resolve()
        : new Promise((resolve) => waiting.push({ count, resolve }));
    page.on("requestfailed", (request) => {
      if (request.url().includes("/__keyprobe/")) failed++;
    });
    await page.route("**/__keyprobe/models", async (route) => {
      requests++;
      for (const waiter of waiting) if (requests >= waiter.count) waiter.resolve();
      const index = Number(route.request().headers().authorization?.split("-").at(-1));
      if (mode === "mixed" || (mode === "partial" && partialReplies++ < 3)) {
        await route.fulfill({ status: [403, 200, 500][index % 3], body: "" }).catch(() => {});
      }
    });
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/api-key-probe.html`);
    const dialog = page.getByRole("dialog");
    const progress = page.locator("[data-api-key-probe-progress]");
    const click = (name) => dialog.getByRole("button", { name, exact: true }).click();
    const idle = () =>
      page.waitForFunction(
        () => !document.querySelector('[role="dialog"] button[aria-expanded]')?.disabled,
      );
    const noFlight = () => page.waitForFunction(() => window.__keyProbe.inFlight() === 0);
    const seed = async (count) => {
      await page.evaluate((count) => window.__keyProbe.seed(count), count);
      await dialog.waitFor({ state: "hidden" });
      await page.evaluate(() => window.__keyProbe.reopen());
      await dialog.waitFor();
    };
    await dialog.locator("[data-api-key-row]").first().waitFor();
    assert.deepEqual(pageErrors, []);
    assert.equal(await dialog.locator("[data-api-key-row]").count(), 25);
    await click("并发检测");
    await page.waitForFunction(() => window.__keyProbe.inFlight() === 1);
    await waitForRequests(8);
    assert.equal(requests, 8);
    assert.equal(await dialog.getByRole("button", { name: "取消", exact: true }).isEnabled(), true);
    assert.equal(
      await dialog.getByRole("button", { name: "添加 Key", exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      await dialog.getByRole("button", { name: "添加方式", exact: true }).isDisabled(),
      true,
    );
    await page.evaluate(() => {
      window.__probeTasks = [];
      window.__probeObserver = new PerformanceObserver((list) =>
        window.__probeTasks.push(...list.getEntries().map((entry) => entry.duration)),
      );
      window.__probeObserver.observe({ type: "longtask" });
    });
    await click("末页");
    assert.equal(await dialog.getByRole("spinbutton").inputValue(), "4000");
    await click("首页");
    await dialog.getByRole("spinbutton").fill("2000");
    await dialog.getByRole("spinbutton").press("Enter");
    assert.equal(await dialog.getByRole("spinbutton").inputValue(), "2000");
    await click("停止检测");
    await idle();
    assert.match(await progress.innerText(), /检测已停止：0 \/ 100000/);
    assert.equal(requests, 8);
    await page.waitForFunction(() => window.__keyProbe.inFlight() === 0);
    assert.equal(await dialog.locator("[data-api-key-row]").count(), 25);
    const longTasks = await page.evaluate(() => {
      window.__probeObserver.disconnect();
      return window.__probeTasks.map(Math.round);
    });
    t.diagnostic(`100k steady-state pagination/stop Long Tasks: ${JSON.stringify(longTasks)}`);

    let before = requests;
    await click("并发检测");
    await page.waitForFunction(() => window.__keyProbe.inFlight() === 1);
    await waitForRequests(before + 8);
    assert.equal(requests - before, 8);
    await click("取消");
    await dialog.waitFor({ state: "hidden" });
    await noFlight();
    assert.ok(failed >= 8, "closing must abort real fetch requests");
    await page.evaluate(() => window.__keyProbe.reopen());
    await dialog.waitFor();
    assert.equal(await progress.count(), 0);

    before = requests;
    await click("并发检测");
    await page.waitForFunction(() => window.__keyProbe.inFlight() === 1);
    await waitForRequests(before + 8);
    await page.evaluate(() => window.__keyProbe.switchScope());
    await noFlight();
    assert.equal(requests - before, 8);
    assert.equal(await progress.count(), 0, "old results must not enter the new scope");

    mode = "mixed";
    await seed(60);
    await click("并发检测");
    await idle();
    assert.match(await progress.innerText(), /检测完成：60 \/ 60/);
    assert.match(await progress.innerText(), /有效 20 · 无效 20 · 失败 20/);
    assert.equal(
      await page.evaluate(
        () => window.__keyProbe.saved().filter((key) => key.enabled === false).length,
      ),
      40,
    );
    await click("末页");
    await click("删除无效 Key（20）");
    await idle();
    assert.equal(await dialog.getByRole("spinbutton").inputValue(), "2");

    mode = "partial";
    partialReplies = 0;
    await seed(100_000);
    await click("并发检测");
    await page.waitForFunction(() =>
      document
        .querySelector("[data-api-key-probe-progress]")
        ?.textContent.includes("已检测 3 / 100000"),
    );
    await click("停止检测");
    await idle();
    assert.match(await progress.innerText(), /检测已停止：3 \/ 100000/);
    assert.match(await progress.innerText(), /有效 1 · 无效 1 · 失败 1/);
    assert.equal(
      await dialog.getByRole("button", { name: "删除无效 Key（1）", exact: true }).isEnabled(),
      true,
    );
    await page.setViewportSize({ width: 375, height: 812 });
    assert.equal(await dialog.getByRole("button", { name: "取消", exact: true }).isEnabled(), true);
    await click("取消");
    await dialog.waitFor({ state: "hidden" });

    mode = "hold";
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.__keyProbe.reopen());
    await dialog.waitFor();
    await click("并发检测");
    await page.waitForFunction(() => window.__keyProbe.inFlight() === 1);
    await page.evaluate(() => window.__keyProbe.unmount());
    await noFlight();
    await dialog.waitFor({ state: "hidden" });
  },
);
