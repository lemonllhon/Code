import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const menu = (page, name) => page.getByRole("menuitem", { name, exact: true });
const closeRecovery = (dialog) =>
  dialog
    .locator('[data-slot="dialog-footer"]')
    .getByRole("button", { name: "关闭", exact: true })
    .click();
const snapshot = (page) => page.evaluate(() => globalThis.__sidebarOrganization.snapshot());

test("section creation recovery and confirmation", { timeout: 140000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  async function openPage(touch) {
    const page = await browser.newPage({
      viewport: { width: touch ? 390 : 1280, height: 960 },
      isMobile: touch,
      hasTouch: touch,
    });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html`);
    await page.getByRole("button", { name: "网站项目", exact: true }).waitFor({ timeout: 30000 });
    const organize = async () => {
      const trigger = page.getByTestId("sidebar-organize");
      if (touch) await trigger.tap();
      else await trigger.hover();
    };
    const dialog = page.getByTestId("sidebar-organization-dialog");
    const title = dialog.getByLabel("分区名称", { exact: true });
    const confirm = dialog.getByRole("button", { name: "确定", exact: true });
    const startCreation = async (name) => {
      await organize();
      await menu(page, "新建分区").click();
      await title.fill(name);
    };
    return { page, organize, dialog, title, confirm, startCreation };
  }

  await t.test(
    "a snapshot confirms creation after both writes and the receipt query lose replies",
    async () => {
      const { page, dialog, confirm, startCreation, organize } = await openPage(false);
      try {
        await startCreation("快照确认");
        await page.evaluate(() =>
          globalThis.__sidebarOrganization.loseNextOrganizationReplies({
            receipt: true,
            emitChange: false,
          }),
        );
        await confirm.click();
        await dialog.waitFor({ state: "detached" });
        const section = page.getByRole("button", { name: "快照确认", exact: true });
        await section.waitFor();
        assert.equal(await section.count(), 1);
        await page.evaluate(() => globalThis.__sidebarOrganization.restoreOrganizationReplies());
        await organize();
        await menu(page, "撤销整理").click();
        await section.waitFor({ state: "detached" });
      } finally {
        await page.close();
      }
    },
  );

  await t.test(
    "closing and reopening on touch retains one exact request across a newer snapshot",
    async () => {
      const { page, dialog, title, confirm, startCreation, organize } = await openPage(true);
      try {
        await startCreation("原提交确认");
        await page.evaluate(() =>
          globalThis.__sidebarOrganization.loseNextOrganizationReplies({
            receipt: true,
            snapshot: true,
          }),
        );
        await confirm.click();
        const recover = dialog.getByRole("button", { name: "确认上次提交", exact: true });
        await recover.waitFor();
        assert.equal(await title.isDisabled(), true);
        await closeRecovery(dialog);
        await dialog.waitFor({ state: "detached" });
        await page.evaluate(() => {
          const api = globalThis.__sidebarOrganization;
          api.restoreOrganizationReplies();
          api.externalSection();
        });
        await organize();
        await menu(page, "确认上次提交").click();
        assert.equal(await title.inputValue(), "原提交确认");
        await recover.click();
        await dialog.waitFor({ state: "detached" });
        const { sections, writes } = await page.evaluate(() => {
          const api = globalThis.__sidebarOrganization;
          return {
            sections: api.snapshot().sections,
            writes: api.calls
              .filter(
                ({ method, params }) =>
                  method === "organize" &&
                  params.mutations.some(
                    (item) => item.type === "create" && item.section.title === "原提交确认",
                  ),
              )
              .map(({ params }) => params),
          };
        });
        assert.deepEqual(
          sections.map(({ title }) => title),
          ["原提交确认", "其它窗口"],
        );
        assert.equal(writes.length, 3);
        assert.deepEqual(writes, [writes[0], writes[0], writes[0]]);
        await organize();
        assert.equal(await menu(page, "撤销整理").isDisabled(), true);
      } finally {
        await page.close();
      }
    },
  );

  await t.test(
    "an explicit conflict releases the frozen request and preserves the editable draft",
    async () => {
      const { page, dialog, title, confirm, startCreation, organize } = await openPage(false);
      try {
        await startCreation("待重新确认");
        await page.evaluate(() => {
          const api = globalThis.__sidebarOrganization;
          api.loseNextOrganizationReplies({ receipt: true, snapshot: true });
          api.rejectNextOrganizationWrites(2);
        });
        await confirm.click();
        const recover = dialog.getByRole("button", { name: "确认上次提交", exact: true });
        await recover.waitFor();
        await closeRecovery(dialog);
        await dialog.waitFor({ state: "detached" });
        await page.evaluate(() => {
          const api = globalThis.__sidebarOrganization;
          api.restoreOrganizationReplies();
          api.externalSection();
        });
        await organize();
        await menu(page, "新建分区").click();
        assert.equal(await title.inputValue(), "待重新确认");
        await recover.click();
        await dialog.getByRole("button", { name: "确认最新位置", exact: true }).click();
        assert.equal(await title.inputValue(), "待重新确认");
        await title.fill("确认后保存");
        await confirm.click();
        await dialog.waitFor({ state: "detached" });
        assert.deepEqual(
          (await snapshot(page)).sections.map(({ title }) => title),
          ["其它窗口", "确认后保存"],
        );
      } finally {
        await page.close();
      }
    },
  );

  for (const touch of [false, true]) {
    const layout = touch ? "touch" : "desktop";
    await t.test(`an unconfirmed edit resumes the original request on ${layout}`, async () => {
      const { page, organize } = await openPage(touch);
      try {
        await page.evaluate(() => globalThis.__sidebarOrganization.externalSection());
        const section = page.getByRole("button", { name: "其它窗口", exact: true });
        if (touch)
          await page.getByRole("button", { name: "其它窗口 · 更多操作", exact: true }).tap();
        else await section.click({ button: "right" });
        await menu(page, "编辑分区…").click();
        const editor = page.getByTestId("sidebar-section-editor");
        const title = editor.getByLabel("分区名称", { exact: true });
        await title.fill("保存结果待确认");
        await page.evaluate(() =>
          globalThis.__sidebarOrganization.loseNextOrganizationReplies({
            receipt: true,
            emitChange: false,
          }),
        );
        await editor.getByRole("button", { name: "保存", exact: true }).click();
        const confirm = editor.getByRole("button", { name: "确认上次提交", exact: true });
        await confirm.waitFor();
        assert.equal(
          await editor
            .getByRole("button", { name: "查看最新内容并保留我的草稿", exact: true })
            .count(),
          0,
        );
        await closeRecovery(editor);
        await editor.waitFor({ state: "detached" });
        await page.evaluate(() => globalThis.__sidebarOrganization.restoreOrganizationReplies());
        await organize();
        await menu(page, "确认上次提交").click();
        assert.equal(await title.inputValue(), "保存结果待确认");
        await confirm.click();
        await editor.waitFor({ state: "detached" });
        const writes = await page.evaluate(() =>
          globalThis.__sidebarOrganization.calls
            .filter(
              ({ method, params }) =>
                method === "organize" &&
                params.mutations.some(({ type }) => type === "editSection"),
            )
            .map(({ params }) => params),
        );
        assert.equal(writes.length, 3);
        assert.deepEqual(writes, [writes[0], writes[0], writes[0]]);
        await page.getByRole("button", { name: "保存结果待确认", exact: true }).waitFor();
      } finally {
        await page.close();
      }
    });

    await t.test(
      `changing add destination keeps a selected existing parent removable on ${layout}`,
      async () => {
        const { page, organize, dialog, confirm } = await openPage(touch);
        try {
          await page.evaluate(() => {
            const api = globalThis.__sidebarOrganization;
            api.externalSection();
            api.moveExternally(
              { kind: "project", workspacePath: api.origin, localProjectId: "project" },
              "external",
            );
          });
          await organize();
          await menu(page, "批量整理").click();
          await page.getByRole("button", { name: "添加已有内容…", exact: true }).click();
          const project = dialog.getByRole("checkbox", { name: /^网站项目 / });
          const chat = dialog.getByRole("checkbox", { name: /^本地项目会话 / });
          await project.click();
          await chat.click();
          await dialog.getByRole("radio", { name: /^其它窗口/ }).click();
          assert.equal(await project.getAttribute("aria-checked"), "true");
          assert.equal(await confirm.isDisabled(), true);
          await project.click();
          assert.equal(await project.count(), 0);
          assert.equal(await chat.getAttribute("aria-checked"), "true");
          await confirm.click();
          await dialog.waitFor({ state: "detached" });
          const { sections } = await snapshot(page);
          assert.deepEqual(
            sections[0].entries.map(({ kind }) => kind),
            ["project", "task"],
          );
        } finally {
          await page.close();
        }
      },
    );

    await t.test(
      `new section preview matches its direct members on ${touch ? "touch" : "desktop"}`,
      async () => {
        const { page, organize, dialog, title, confirm } = await openPage(touch);
        try {
          await organize();
          await menu(page, "批量整理").click();
          await page.getByRole("checkbox", { name: "已选择 网站项目", exact: true }).click();
          const chat = page.locator("[data-task-item-key]").filter({ hasText: "本地项目会话" });
          await chat.getByRole("checkbox").click();
          await page.getByRole("button", { name: "移入分区…", exact: true }).click();
          await dialog.getByRole("button", { name: "新建分区并移入…", exact: true }).click();
          await title.fill("项目与会话");
          const preview = dialog.getByTestId("sidebar-member-selection").getByRole("listitem");
          assert.deepEqual(await preview.allTextContents(), ["网站项目"]);
          await confirm.click();
          await dialog.waitFor({ state: "detached" });
          const section = (await snapshot(page)).sections.find(
            ({ title }) => title === "项目与会话",
          );
          assert.deepEqual(
            section.entries.map(({ kind }) => kind),
            ["project"],
          );
          await chat.waitFor();
          assert.equal(await chat.count(), 1);
        } finally {
          await page.close();
        }
      },
    );

    await t.test(
      `unchanged quick rename keeps the previous undo on ${touch ? "touch" : "desktop"}`,
      async () => {
        const { page, organize, dialog, title, confirm, startCreation } = await openPage(touch);
        try {
          await startCreation("刚创建的分区");
          await confirm.click();
          await dialog.waitFor({ state: "detached" });
          const section = page.getByRole("button", { name: "刚创建的分区", exact: true });
          const baseline = await snapshot(page);
          if (touch)
            await page.getByRole("button", { name: "刚创建的分区 · 更多操作", exact: true }).tap();
          else await section.click({ button: "right" });
          await menu(page, "重命名分区").click();
          await title.fill(" 刚创建的分区 ");
          assert.equal(await confirm.isDisabled(), true);
          await title.press("Enter");
          assert.equal(await dialog.isVisible(), true);
          assert.deepEqual(await snapshot(page), baseline);
          await dialog.getByRole("button", { name: "取消", exact: true }).click();
          await organize();
          await menu(page, "撤销整理").click();
          await section.waitFor({ state: "detached" });
        } finally {
          await page.close();
        }
      },
    );
  }
});
