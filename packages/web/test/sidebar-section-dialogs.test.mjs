import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "section dialogs retain default intent and guard pending submissions",
  { timeout: 150000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const openSection = async ({ touch = false, withDefault = true, withRemote = false } = {}) => {
      const page = await browser.newPage({
        viewport: { width: touch ? 390 : 1280, height: 960 },
        isMobile: touch,
        hasTouch: touch,
      });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html`);
      await page.getByRole("button", { name: "网站项目", exact: true }).waitFor();
      await page.evaluate(
        ({ withDefault, withRemote }) => {
          const api = globalThis.__sidebarOrganization;
          const snapshot = api.snapshot();
          const project = { kind: "project", workspacePath: api.origin, localProjectId: "project" };
          const worktree = {
            kind: "worktree",
            origin: { workspacePath: api.origin },
            bindingId: "tree-a",
          };
          const remote = {
            kind: "project",
            workspacePath: api.origin,
            workspaceIdentity: api.identity,
          };
          snapshot.sections = [
            withDefault
              ? {
                  id: "intent",
                  title: "验证分区",
                  entries: withRemote ? [project, worktree, remote] : [project, worktree],
                  defaultTargetRef: project,
                }
              : { id: "intent", title: "验证分区", entries: [worktree] },
            { id: "move-destination", title: "移动目标", entries: [] },
          ];
          localStorage.setItem("sidebar-fixture-organization", JSON.stringify(snapshot));
        },
        { withDefault, withRemote },
      );
      await page.reload();
      await page.getByRole("button", { name: "验证分区", exact: true }).waitFor();
      return page;
    };

    const editSection = async (page, touch = false) => {
      if (touch) await page.getByRole("button", { name: "验证分区 · 更多操作", exact: true }).tap();
      else
        await page
          .getByRole("button", { name: "验证分区", exact: true })
          .click({ button: "right" });
      await page.getByRole("menuitem", { name: "编辑分区…", exact: true }).click();
      return page.getByTestId("sidebar-section-editor");
    };
    const reviewLatest = (editor) =>
      editor.getByRole("button", { name: "查看最新内容并保留我的草稿", exact: true });

    await t.test("implicit default removal keeps the concurrent replacement", async () => {
      const page = await openSection();
      try {
        const editor = await editSection(page);
        await editor.getByRole("button", { name: "网站项目 · 移出当前分区", exact: true }).click();
        await page.evaluate(() => {
          const api = globalThis.__sidebarOrganization;
          const section = api.snapshot().sections[0];
          api.setDefaultTargetExternally(section.id, section.entries[1]);
        });
        await reviewLatest(editor).click();
        const target = editor.getByRole("combobox", { name: "默认新建目标", exact: true });
        assert.equal((await target.innerText()).trim(), "登录优化");
        await editor.getByRole("button", { name: "保存", exact: true }).click();
        await editor.waitFor({ state: "detached" });
        const section = await page.evaluate(
          () => globalThis.__sidebarOrganization.snapshot().sections[0],
        );
        assert.deepEqual(
          section.entries.map(({ kind }) => kind),
          ["worktree"],
        );
        assert.equal(section.defaultTargetRef.bindingId, "tree-a");
      } finally {
        await page.close();
      }
    });

    await t.test(
      "pending save blocks dismissal and a conflict keeps the editable draft",
      async () => {
        const page = await openSection();
        try {
          const editor = await editSection(page);
          const title = editor.getByLabel("分区名称", { exact: true });
          await title.fill("需要保留的草稿");
          await page.evaluate(() => globalThis.__sidebarOrganization.holdNextOrganizationWrite());
          await editor.getByRole("button", { name: "保存", exact: true }).click();
          await page.waitForFunction(() =>
            globalThis.__sidebarOrganization.hasHeldOrganizationWrite(),
          );
          const cancel = editor.getByRole("button", { name: "取消", exact: true });
          assert.equal(await cancel.isDisabled(), true);
          assert.equal(await title.isDisabled(), true);
          await editor.getByRole("button", { name: "保存中…", exact: true }).waitFor();
          await page.keyboard.press("Escape");
          assert.equal(await editor.isVisible(), true);
          await page.evaluate(() => {
            const api = globalThis.__sidebarOrganization;
            api.externalSection();
            api.releaseOrganizationWrite();
          });
          await reviewLatest(editor).waitFor();
          await editor.getByRole("alert").filter({ hasText: "内容已被其它窗口修改" }).waitFor();
          assert.equal(await title.inputValue(), "需要保留的草稿");
          await page.waitForFunction(
            () =>
              !document
                .querySelector('[data-testid="sidebar-section-editor"] input')
                .matches(":disabled"),
          );
          await reviewLatest(editor).click();
          await editor.getByRole("button", { name: "保存", exact: true }).click();
          await editor.waitFor({ state: "detached" });
          await page.getByRole("button", { name: "需要保留的草稿", exact: true }).waitFor();
        } finally {
          await page
            .evaluate(() => globalThis.__sidebarOrganization.releaseOrganizationWrite())
            .catch(() => {});
          await page.close();
        }
      },
    );

    await t.test("unavailable manual override keeps the concurrent valid default", async () => {
      const page = await openSection({ withRemote: true });
      try {
        const editor = await editSection(page);
        const title = editor.getByLabel("分区名称", { exact: true });
        const target = editor.getByRole("combobox", { name: "默认新建目标", exact: true });
        await title.fill("保留最新默认目标");
        await target.click();
        await page.getByRole("option", { name: "登录优化", exact: true }).click();
        await page.evaluate(() => {
          const api = globalThis.__sidebarOrganization;
          const section = api.snapshot().sections[0];
          api.moveExternally(section.entries[1], "move-destination");
          api.setDefaultTargetExternally(section.id, section.entries[2]);
        });
        await reviewLatest(editor).click();
        assert.equal((await target.innerText()).trim(), "远程服务");
        await editor.getByRole("button", { name: "保存", exact: true }).click();
        await editor.waitFor({ state: "detached" });
        assert.equal(
          await page.evaluate(() => {
            const api = globalThis.__sidebarOrganization;
            return api.snapshot().sections[0].defaultTargetRef?.workspaceIdentity === api.identity;
          }),
          true,
        );
      } finally {
        await page.close();
      }
    });

    await t.test(
      "moves exclude the current section and preserve existing members on mixed moves",
      async () => {
        const page = await openSection();
        try {
          const project = page.getByRole("button", { name: "网站项目", exact: true });
          await project.click({ button: "right" });
          await page.getByRole("menuitem", { name: "移动到其它分区…", exact: true }).click();
          const dialog = page.getByTestId("sidebar-organization-dialog");
          await dialog.getByRole("radio", { name: /移动目标/ }).waitFor();
          assert.equal(await dialog.getByRole("radio", { name: /验证分区/ }).count(), 0);
          await dialog.getByRole("radio", { name: /移动目标/ }).click();
          await dialog.getByRole("button", { name: "确定", exact: true }).click();
          await dialog.waitFor({ state: "detached" });

          await page.getByTestId("sidebar-organize").hover();
          await page.getByRole("menuitem", { name: "批量整理", exact: true }).click();
          await page.getByRole("checkbox", { name: "已选择 网站项目", exact: true }).click();
          await page.getByRole("checkbox", { name: "已选择 登录优化", exact: true }).click();
          await page.getByRole("button", { name: "移入分区…", exact: true }).click();
          await dialog.getByRole("radio", { name: /验证分区/ }).click();
          await dialog.getByRole("button", { name: "确定", exact: true }).click();
          await dialog.waitFor({ state: "detached" });

          const state = await page.evaluate(() => globalThis.__sidebarOrganization.snapshot());
          assert.deepEqual(
            state.sections[0].entries.map(({ kind }) => kind),
            ["worktree", "project"],
          );
          assert.deepEqual(state.sections[1].entries, []);
        } finally {
          await page.close();
        }
      },
    );

    await t.test(
      "ordinary write failure shows a retryable error instead of a conflict",
      async () => {
        const page = await openSection();
        try {
          const editor = await editSection(page);
          const title = editor.getByLabel("分区名称", { exact: true });
          await title.fill("再次保存");
          const revision = await page.evaluate(() => {
            const api = globalThis.__sidebarOrganization;
            api.rejectNextOrganizationWrites(2);
            return api.snapshot().revision;
          });
          const save = editor.getByRole("button", { name: "保存", exact: true });
          await save.click();
          await editor
            .getByRole("alert")
            .filter({ hasText: "保存失败，草稿已保留，请重试。" })
            .waitFor();
          assert.equal(await title.inputValue(), "再次保存");
          assert.equal(await reviewLatest(editor).count(), 0);
          assert.equal(
            await page.evaluate(() => globalThis.__sidebarOrganization.snapshot().revision),
            revision,
          );
          await save.click();
          await editor.waitFor({ state: "detached" });
          await page.getByRole("button", { name: "再次保存", exact: true }).waitFor();
        } finally {
          await page.close();
        }
      },
    );

    for (const touch of [false, true]) {
      const layout = touch ? "touch" : "desktop";
      const openOrganize = async (page) => {
        const menu = page.getByTestId("sidebar-organize");
        if (touch) await menu.tap();
        else await menu.hover();
      };
      const startBatch = async (page) => {
        await openOrganize(page);
        await page.getByRole("menuitem", { name: "批量整理", exact: true }).click();
      };
      await t.test(
        `moving a project with its natural chat keeps them together on ${layout}`,
        async () => {
          const page = await openSection({ touch });
          try {
            await startBatch(page);
            await page.getByRole("checkbox", { name: "已选择 网站项目", exact: true }).click();
            const chat = page.locator("[data-task-item-key]").filter({ hasText: "本地项目会话" });
            await chat.getByRole("checkbox").click();
            await page.getByRole("button", { name: "移入分区…", exact: true }).click();
            const dialog = page.getByTestId("sidebar-organization-dialog");
            await dialog.getByRole("radio", { name: /移动目标/ }).waitFor();
            assert.equal(await dialog.getByRole("radio", { name: /验证分区/ }).count(), 0);
            await dialog.getByRole("radio", { name: /移动目标/ }).click();
            const preview = dialog.getByTestId("sidebar-member-selection");
            assert.equal(await preview.getByRole("listitem").count(), 1);
            assert.match(await preview.innerText(), /网站项目/);
            await dialog.getByRole("button", { name: "确定", exact: true }).click();
            await dialog.waitFor({ state: "detached" });
            const state = await page.evaluate(() => globalThis.__sidebarOrganization.snapshot());
            assert.deepEqual(
              state.sections.map((section) => section.entries.map(({ kind }) => kind)),
              [["worktree"], ["project"]],
            );
            await chat.waitFor();
            assert.equal(await chat.count(), 1);
          } finally {
            await page.close();
          }
        },
      );
      await t.test(
        `returning to natural placement requires an explicit placement on ${layout}`,
        async () => {
          const page = await openSection({ touch, withDefault: false });
          try {
            const project = page.getByRole("button", { name: "网站项目", exact: true });
            if (touch) await project.getByLabel("更多", { exact: true }).tap();
            else await project.click({ button: "right" });
            await page.getByRole("menuitem", { name: "移入分区…", exact: true }).click();
            const dialog = page.getByTestId("sidebar-organization-dialog");
            const natural = dialog.getByRole("radio", { name: "返回自然位置", exact: true });
            await dialog.getByRole("radio", { name: /验证分区/ }).waitFor();
            assert.equal(await natural.count(), 0);
            await dialog.getByRole("button", { name: "取消", exact: true }).click();
            await startBatch(page);
            await page.getByRole("checkbox", { name: "已选择 网站项目", exact: true }).click();
            await page.getByRole("checkbox", { name: "已选择 登录优化", exact: true }).click();
            await page.getByRole("button", { name: "移入分区…", exact: true }).click();
            await natural.click();
            const preview = dialog.getByTestId("sidebar-member-selection");
            assert.equal(await preview.getByRole("listitem").count(), 1);
            assert.match(await preview.innerText(), /登录优化/);
            await dialog.getByRole("button", { name: "确定", exact: true }).click();
            await dialog.waitFor({ state: "detached" });
            const { snapshot, calls } = await page.evaluate(() => {
              const api = globalThis.__sidebarOrganization;
              return {
                snapshot: api.snapshot(),
                calls: api.calls.filter(({ method }) => method === "organize"),
              };
            });
            assert.equal(calls.length, 1);
            const [move] = calls[0].params.mutations;
            assert.equal(move.sectionId, null);
            assert.deepEqual(
              move.entries.map(({ kind }) => kind),
              ["worktree"],
            );
            assert.deepEqual(snapshot.sections[0].entries, []);
          } finally {
            await page.close();
          }
        },
      );
      await t.test(
        `a committed save with two missing acknowledgements closes on ${layout}`,
        async () => {
          const page = await openSection({ touch });
          try {
            const concurrent = !touch;
            const editor = await editSection(page, touch);
            await editor.getByLabel("分区名称", { exact: true }).fill("已确认的名称");
            const before = await page.evaluate((concurrent) => {
              const api = globalThis.__sidebarOrganization;
              api.loseNextOrganizationReplies({ concurrent });
              return api.snapshot().revision;
            }, concurrent);
            await editor.getByRole("button", { name: "保存", exact: true }).click();
            await editor.waitFor({ state: "detached" });
            await page.getByRole("button", { name: "已确认的名称", exact: true }).waitFor();
            const { snapshot, calls } = await page.evaluate(() => {
              const api = globalThis.__sidebarOrganization;
              return {
                snapshot: api.snapshot(),
                calls: api.calls.filter(
                  ({ method }) => method === "organize" || method === "organizationReceipt",
                ),
              };
            });
            assert.equal(snapshot.revision, before + (concurrent ? 2 : 1));
            assert.deepEqual(
              calls.map(({ method }) => method),
              ["organize", "organize", "organizationReceipt"],
            );
            assert.deepEqual(calls[0].params, calls[1].params);
            assert.deepEqual(calls[1].params, calls[2].params);
            await openOrganize(page);
            const undo = page.getByRole("menuitem", { name: "撤销整理", exact: true });
            assert.equal(await undo.isDisabled(), concurrent);
            if (!concurrent) {
              await undo.click();
              await page.getByRole("button", { name: "验证分区", exact: true }).waitFor();
            }
          } finally {
            await page.close();
          }
        },
      );
    }

    await t.test("all-unavailable targets have an explanation on a touch sidebar", async () => {
      const page = await openSection({ touch: true, withDefault: false });
      try {
        await page.evaluate(() => globalThis.__sidebarOrganization.setStatus("tree-a", "failed"));
        await page.getByRole("button", { name: "验证分区 · 更多操作", exact: true }).tap();
        await page.getByRole("menuitem", { name: "在此新建会话…", exact: true }).tap();
        const dialog = page.getByTestId("sidebar-organization-dialog");
        await dialog
          .getByRole("status")
          .filter({ hasText: "此分区暂无可用的新建目标。" })
          .waitFor();
        assert.equal(await dialog.getByRole("checkbox", { name: /^登录优化 / }).isDisabled(), true);
        assert.equal(
          await dialog.getByRole("button", { name: "确定", exact: true }).isDisabled(),
          true,
        );
      } finally {
        await page.close();
      }
    });
  },
);
