import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("缺失的外部工作树只移除记录，确认时核对目录并保留聊天", { timeout: 120_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const url = `http://127.0.0.1:${port}/test/fixtures/worktree-sidebar.html?external`;
  for (const width of [1280, 390]) {
    const english = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(12_000);
    page.setDefaultNavigationTimeout(45_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const remove = english ? "Remove from LCode" : "从 LCode 移除";
    const menu = page.getByRole("menuitem", { name: remove, exact: true });
    const tree = page.locator('[data-binding-id="tree-a"]');
    const settings = page.getByTestId("settings-worktrees-section");
    const dialog = page.getByRole("alertdialog");
    const confirm = dialog.getByRole("button", { name: remove, exact: true });
    const mutations = () =>
      page.evaluate(() =>
        globalThis.__worktreeSidebar.calls.filter((call) =>
          ["archive", "detachMissingWorkspace"].includes(call.method),
        ),
      );
    await page.goto(url + (english ? "&english" : ""));
    await page.getByTestId("sidebar-worktrees-tab").click();
    await page.locator('[data-binding-id="tree-b"]').click({ button: "right" });
    await page.getByRole("menu").waitFor();
    assert.equal(await menu.count(), 0, "切换分支不代表目录消失");
    await page.keyboard.press("Escape");
    if (english) await tree.getByRole("button", { name: "Worktree actions" }).click();
    else await tree.click({ button: "right" });
    await page.getByRole("menu").waitFor();
    assert.equal(await menu.count(), 1);
    await menu.click();
    const text = await dialog.innerText();
    assert.match(text, /worktree\/task-a/);
    assert.match(text, /\/fixture\/tree-a/);
    assert.match(text, english ? /keep.*branch.*chat/i : /保留.*分支.*聊天/);
    assert.doesNotMatch(text, /永久删除|删除目录|permanently delete|directory to delete/i);
    assert.ok(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth));
    await dialog.getByRole("button", { name: english ? "Cancel" : "取消" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(await mutations(), []);
    await settings.getByRole("button", { name: english ? "Back to list" : "返回列表" }).click();
    const list = settings.getByTestId("worktree-settings-list");
    await list.getByText("worktree/task-a", { exact: true }).click({ button: "right" });
    await menu.click();
    await page.evaluate(() => globalThis.__worktreeSidebar.failNextDelete());
    await confirm.press("Enter");
    await dialog
      .getByRole("alert")
      .filter({ hasText: english ? /update.*Host/i : /更新.*Host/ })
      .waitFor();
    await confirm.click();
    await page.waitForFunction(
      () =>
        globalThis.__worktreeSidebar.calls.filter((c) => c.method === "detachMissingWorkspace")
          .length === 2,
    );
    assert.equal(await dialog.getByTestId("worktree-discard-confirm").isDisabled(), true);
    await page.evaluate(() => globalThis.__worktreeSidebar.releaseDetach());
    await dialog.waitFor({ state: "detached" });
    await list.getByText("worktree/task-b", { exact: true }).waitFor();
    assert.equal(await list.getByText("worktree/task-a", { exact: true }).count(), 0);
    const expected = {
      method: "detachMissingWorkspace",
      params: {
        workspacePath: "/fixture/repo",
        bindingId: "tree-a",
        checkoutPath: "/fixture/tree-a",
        branch: "worktree/task-a",
      },
    };
    assert.deepEqual(await mutations(), [expected, expected]);
    const facts = await page.evaluate(() => globalThis.__worktreeSidebar.facts());
    assert.deepEqual(facts.taskIds, ["ordinary", "root-a", "fork-a", "root-b"]);
    assert.deepEqual(facts.retired, {});
    await page.getByTestId("fixture-close-settings").click();
    await page.locator('[data-binding-id="tree-b"]').waitFor();
    assert.equal(await tree.count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
  const page = await browser.newPage();
  await page.goto(url + "=restored");
  await page.getByTestId("sidebar-worktrees-tab").click();
  await page.locator('[data-binding-id="tree-a"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "从 LCode 移除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "从 LCode 移除" }).click();
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  await page
    .getByTestId("worktree-settings-details")
    .getByText(/目录已存在/)
    .waitFor();
  assert.equal(await page.getByRole("button", { name: "从 LCode 移除" }).count(), 0);
  assert.deepEqual(await page.evaluate(() => globalThis.__worktreeSidebar.facts().bindingIds), [
    "tree-a",
    "tree-b",
  ]);
  await page.close();
});
