import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const rowAt = (dialog, path) => dialog.locator(`[data-project-member="${path}"]`);

test(
  "project editor saves worktree choices independently for each workset",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 900, height: 750 } });
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/project-form.html?memberWorktree`);
    const editor = page.getByTestId("sidebar-project-editor");
    const openEditor = async () => {
      await page.getByText("网站项目", { exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "编辑项目…", exact: true }).click();
      await editor.getByLabel("项目名称", { exact: true }).waitFor();
    };
    const selectSet = async (name) => {
      await editor.getByRole("combobox", { name: "工作集", exact: true }).click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    await openEditor();
    await selectSet("前后端登录联调");
    const control = rowAt(editor, "/fixture/repo").getByTestId("project-member-worktree");
    await control.click();
    const options = page.getByTestId("project-member-worktree-options");
    await options.getByRole("button", { name: /支付工作树/ }).waitFor();
    assert.equal(await options.getByRole("button", { name: /托管工作树/ }).count(), 0);
    await options.getByRole("button", { name: /支付工作树/ }).click();
    assert.equal(await control.innerText(), "支付工作树");
    await selectSet("另一个工作集");
    await control.click();
    await options.getByRole("textbox", { name: "新分支名（可选）" }).fill("review/third");
    await options.getByRole("button", { name: "main", exact: true }).click();
    assert.equal(await control.innerText(), "main");
    await editor.getByRole("button", { name: "保存", exact: true }).click();
    await editor.waitFor({ state: "hidden" });
    await page.reload();
    await page
      .getByRole("button", { name: "前后端登录联调", exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "编辑所属项目…", exact: true }).click();
    await editor.getByLabel("项目名称", { exact: true }).waitFor();
    await control.getByText("支付工作树").waitFor();
    await selectSet("另一个工作集");
    await control.getByText("main").waitFor();
    const choices = await page.evaluate(
      () =>
        globalThis.__sidebarOrganization.settings().projectDefinitions.projects[0].members[0]
          .worktreeChoices,
    );
    assert.deepEqual(choices, {
      ["a".repeat(32)]: { kind: "reuse", bindingId: "9".repeat(32), sourcePath: "/fixture/repo" },
      ["c".repeat(32)]: { kind: "create", baseRef: "main", branchName: "review/third" },
    });
  },
);

test(
  "a missing member keeps the session history and draft available until recovery",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1000, height: 750 } });
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?worktree-recovery`,
    );
    const saved = page.getByText("Saved session message", { exact: true });
    const retry = page.getByRole("button", { name: "重试恢复工作集", exact: true });
    await retry.waitFor();
    await saved.waitFor();
    await page.getByText("Member worktree is missing.", { exact: true }).waitFor();
    const send = page.getByTestId("v4-composer-send");
    assert.equal(await send.isDisabled(), true);
    await retry.click();
    await retry.waitFor({ state: "hidden" });
    await saved.waitFor();
    const draft = page.getByTestId("v4-composer-input");
    await draft.getByText("Existing draft", { exact: true }).waitFor();
    assert.equal(await send.isEnabled(), true);
    assert.deepEqual(await page.evaluate(() => globalThis.__ownerRecovery.requests), [false, true]);
  },
);
