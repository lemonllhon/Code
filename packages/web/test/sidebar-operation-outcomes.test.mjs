import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const menu = (page, name) => page.getByRole("menuitem", { name, exact: true });
const snapshot = (page) => page.evaluate(() => globalThis.__sidebarOrganization.snapshot());

test("sidebar operation outcomes", { timeout: 150000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const touch of [false, true]) {
    const layout = touch ? "touch" : "desktop";
    const openPage = async () => {
      const page = await browser.newPage({
        viewport: { width: touch ? 390 : 1280, height: 960 },
        isMobile: touch,
        hasTouch: touch,
      });
      page.setDefaultNavigationTimeout(45000);
      page.setDefaultTimeout(15000);
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html`);
      await page.getByRole("button", { name: "网站项目", exact: true }).waitFor({ timeout: 30000 });
      const organize = async () => {
        const trigger = page.getByTestId("sidebar-organize");
        if (touch) await trigger.tap();
        else await trigger.hover();
      };
      return { page, organize, dialog: page.getByTestId("sidebar-organization-dialog") };
    };

    await t.test(
      `creation at capacity explains the limit and existing sections stay editable on ${layout}`,
      async () => {
        const { page, organize, dialog } = await openPage();
        try {
          await page.evaluate(() => {
            const snapshot = globalThis.__sidebarOrganization.snapshot();
            snapshot.sections = Array.from({ length: 500 }, (_, i) => ({
              id: `limit-${i}`,
              title: `容量验证 ${i + 1}`,
              entries: [],
            }));
            localStorage.setItem("sidebar-fixture-organization", JSON.stringify(snapshot));
          });
          await page.reload();
          const section = page.getByRole("button", { name: "容量验证 1", exact: true });
          await section.waitFor();
          await organize();
          await menu(page, "新建分区").click();
          const title = dialog.getByLabel("分区名称", { exact: true });
          await title.fill("超过分区上限");
          await dialog
            .getByRole("status")
            .filter({ hasText: /已达到 500 个分区的上限/ })
            .waitFor();
          assert.equal(
            await dialog.getByRole("button", { name: "确定", exact: true }).isDisabled(),
            true,
          );
          await title.press("Enter");
          await dialog.getByRole("button", { name: "取消", exact: true }).click();
          await dialog.waitFor({ state: "detached" });
          if (touch)
            await page.getByRole("button", { name: "容量验证 1 · 更多操作", exact: true }).tap();
          else await section.click({ button: "right" });
          await menu(page, "编辑分区…").click();
          const editor = page.getByTestId("sidebar-section-editor");
          await editor.getByLabel("分区名称", { exact: true }).fill("仍可编辑");
          await editor.getByRole("button", { name: "保存", exact: true }).click();
          await editor.waitFor({ state: "detached" });
          const { sections } = await snapshot(page);
          assert.equal(sections.length, 500);
          assert.equal(sections[0].title, "仍可编辑");
          assert.equal(
            await page.evaluate(() =>
              globalThis.__sidebarOrganization.calls.some(
                ({ method, params }) =>
                  method === "organize" && params.mutations.some(({ type }) => type === "create"),
              ),
            ),
            false,
          );
        } finally {
          await page.close();
        }
      },
    );

    await t.test(
      `a move with missing replies can be confirmed after closing and undone on ${layout}`,
      async () => {
        const { page, organize, dialog } = await openPage();
        try {
          await page.evaluate(() => globalThis.__sidebarOrganization.externalSection());
          const project = page.getByRole("button", { name: "网站项目", exact: true });
          if (touch) await project.getByLabel("更多", { exact: true }).tap();
          else await project.click({ button: "right" });
          await menu(page, "移入分区…").click();
          const destination = dialog.getByRole("radio", { name: /^其它窗口/ });
          await destination.click();
          const before = await snapshot(page);
          await page.evaluate(() =>
            globalThis.__sidebarOrganization.loseNextOrganizationReplies({
              receipt: true,
              emitChange: false,
            }),
          );
          await dialog.getByRole("button", { name: "确定", exact: true }).click();
          const recover = dialog.getByRole("button", { name: "确认上次提交", exact: true });
          await recover.waitFor();
          assert.equal(await dialog.getByText("内容已被其它窗口修改", { exact: false }).count(), 0);
          await dialog
            .locator('[data-slot="dialog-footer"]')
            .getByRole("button", { name: "关闭", exact: true })
            .click();
          await dialog.waitFor({ state: "detached" });
          await page.evaluate(() => globalThis.__sidebarOrganization.restoreOrganizationReplies());
          await organize();
          await menu(page, "确认上次提交").click();
          assert.equal(await destination.getAttribute("aria-checked"), "true");
          await recover.click();
          await dialog.waitFor({ state: "detached" });
          const after = await snapshot(page);
          assert.equal(after.revision, before.revision + 1);
          assert.deepEqual(
            after.sections[0].entries.map(({ kind }) => kind),
            ["project"],
          );
          const calls = await page.evaluate(() =>
            globalThis.__sidebarOrganization.calls
              .filter(
                ({ method, params }) =>
                  method === "organize" &&
                  params.mutations.some(
                    ({ type, sectionId }) => type === "move" && sectionId === "external",
                  ),
              )
              .map(({ params }) => params),
          );
          assert.equal(calls.length, 3);
          assert.deepEqual(calls, [calls[0], calls[0], calls[0]]);
          await organize();
          await menu(page, "撤销整理").click();
          await page.waitForFunction(
            (revision) => globalThis.__sidebarOrganization.snapshot().revision > revision,
            after.revision,
          );
          assert.deepEqual((await snapshot(page)).sections, before.sections);
        } finally {
          await page.close();
        }
      },
    );
  }
});
