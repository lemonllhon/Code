import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const menu = (page, name) => page.getByRole("menuitem", { name, exact: true });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const organize = (page) => page.getByTestId("sidebar-organize").hover();
const dialog = (page) => page.getByTestId("sidebar-organization-dialog");

test("sidebar organization readiness", { timeout: 120000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const openPage = async (subtest, query = "") => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
    subtest.after(() => page.close());
    page.setDefaultNavigationTimeout(45000);
    page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html${query}`);
    await button(page, "网站项目").waitFor({ timeout: 30000 });
    return page;
  };

  await t.test(
    "a late initial read failure preserves a confirmed organization snapshot",
    async (subtest) => {
      const page = await openPage(subtest, "?hold-initial-organization-read");
      await page.waitForFunction(() => globalThis.__sidebarOrganization.hasHeldInitialSnapshot());
      await page.evaluate(() => globalThis.__sidebarOrganization.externalSection());
      await button(page, "其它窗口").waitFor();
      await page.evaluate(async () => {
        globalThis.__sidebarOrganization.rejectInitialSnapshot();
        await new Promise(requestAnimationFrame);
      });
      await organize(page);
      assert.equal(await menu(page, "新建分区").isEnabled(), true);
      assert.equal(
        await page.getByText("组织服务不可用，已保留当前结构。", { exact: true }).count(),
        0,
      );
    },
  );

  await t.test(
    "a valid subscription snapshot re-enables organization after initial failure",
    async (subtest) => {
      const page = await openPage(subtest, "?hold-initial-organization-read");
      await page.waitForFunction(() => globalThis.__sidebarOrganization.hasHeldInitialSnapshot());
      await page.evaluate(() => globalThis.__sidebarOrganization.rejectInitialSnapshot());
      const unavailable = page.getByText("组织服务不可用，已保留当前结构。", { exact: true });
      await unavailable.waitFor();
      await organize(page);
      assert.equal(await menu(page, "新建分区").isDisabled(), true);
      await page.keyboard.press("Escape");
      await page.evaluate(() => globalThis.__sidebarOrganization.externalSection());
      await button(page, "其它窗口").hover();
      await unavailable.waitFor({ state: "detached" });
      await organize(page);
      assert.equal(await menu(page, "新建分区").isEnabled(), true);
    },
  );

  await t.test(
    "time sort waits for a valid organization snapshot while layout stays usable",
    async (subtest) => {
      const page = await openPage(subtest, "?sorting&hold-initial-organization-read");
      await page.waitForFunction(() => globalThis.__sidebarOrganization.hasHeldInitialSnapshot());
      await page
        .getByTestId("workspace-list")
        .locator("..")
        .click({
          button: "right",
          position: { x: 3, y: 3 },
        });
      await menu(page, "排序与布局").hover();
      assert.equal(await menu(page, "最近创建").isDisabled(), true);
      assert.equal(await menu(page, "按日期分段").isEnabled(), true);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.locator("[data-slot=context-menu-content]").waitFor({ state: "detached" });
      await organize(page);
      await menu(page, "排序与布局").hover();
      const created = menu(page, "最近创建");
      const dates = menu(page, "按日期分段");
      assert.equal(await created.isDisabled(), true);
      assert.equal(await dates.isEnabled(), true);
      await dates.click();
      await page.waitForFunction(
        () =>
          JSON.parse(localStorage.getItem("lcode-sidebar-task-preferences")).organizeBy ===
          "chronological",
      );
      await page.evaluate(() => globalThis.__sidebarOrganization.externalSection());
      await button(page, "其它窗口").hover();
      await organize(page);
      await menu(page, "排序与布局").hover();
      await created.click();
      await page.waitForFunction(
        () =>
          JSON.parse(localStorage.getItem("lcode-sidebar-task-preferences")).sortBy === "created",
      );
      await page.evaluate(() => globalThis.__sidebarOrganization.rejectInitialSnapshot());
    },
  );

  await t.test(
    "an equal revision on a new organization service cannot enable the old undo",
    async (subtest) => {
      const page = await openPage(subtest);
      await organize(page);
      await menu(page, "新建分区").click();
      await dialog(page).getByLabel("分区名称", { exact: true }).fill("原实例的分区");
      await button(dialog(page), "确定").click();
      await dialog(page).waitFor({ state: "detached" });
      await page.evaluate(() => {
        const { snapshot, replaceOrganizationSource } = globalThis.__sidebarOrganization;
        const next = snapshot();
        next.sections[0].title = "替换服务的同版本分区";
        replaceOrganizationSource(next);
      });
      await button(page, "替换服务的同版本分区").waitFor();
      await organize(page);
      assert.equal(await menu(page, "撤销整理").isDisabled(), true);
    },
  );

  await t.test("a dismissed service cannot apply a late time-sort preference", async (subtest) => {
    const page = await openPage(subtest, "?sorting&child-sorting");
    const local = page.locator('[data-task-item-key$=":local"]');
    const second = page.locator('[data-task-item-key$=":second"]');
    await local.dragTo(second, { targetPosition: { x: 25, y: 3 } });
    await page.waitForFunction(() =>
      globalThis.__sidebarOrganization.snapshot().rootOrders.some(({ kind }) => kind === "task"),
    );
    await page.evaluate(() => globalThis.__sidebarOrganization.holdNextOrganizationWrite());
    await organize(page);
    await menu(page, "排序与布局").hover();
    await menu(page, "最近创建").click();
    await page.waitForFunction(() => globalThis.__sidebarOrganization.hasHeldOrganizationWrite());
    await page.evaluate(() => {
      const { snapshot, replaceOrganizationSource } = globalThis.__sidebarOrganization;
      const next = snapshot();
      next.sections = [{ id: "new-service", title: "新实例已就绪", entries: [] }];
      next.rootOrders = [];
      replaceOrganizationSource(next);
    });
    await button(page, "新实例已就绪").waitFor();
    await page.evaluate(async () => {
      globalThis.__sidebarOrganization.releaseOrganizationWrite();
      await new Promise(requestAnimationFrame);
    });
    await page.waitForFunction(() =>
      globalThis.__sidebarOrganization.snapshot().rootOrders.every(({ kind }) => kind !== "task"),
    );
    const preference = await page.evaluate(
      () => JSON.parse(localStorage.getItem("lcode-sidebar-task-preferences")).sortBy,
    );
    assert.equal(preference, "updated");
  });
});
