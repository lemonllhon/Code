import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "explicit reuse attaches an external checkout after the switch is enabled",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?occupiedBranch&reuseExternal`,
    );
    const controls = page.getByTestId("draft-execution-controls");
    await controls.getByTestId("draft-execution-mode").click();
    await page.getByRole("option", { name: "独立工作树", exact: true }).click();
    await controls.getByTestId("worktree-base-trigger").click();
    const row = page
      .getByTestId("worktree-base-picker")
      .getByTestId("git-branch-row")
      .filter({ hasText: "external" });
    await row.click();
    const reuse = row.getByRole("switch");
    assert.equal(await reuse.isChecked(), false);
    const countAttachments = () =>
      page.evaluate(() =>
        globalThis.__worktreeFixture.calls.filter(({ method }) => method === "attachWorkspace"),
      );
    assert.deepEqual(await countAttachments(), []);
    await reuse.click();
    await page.waitForFunction(
      () => globalThis.__worktreeFixture.draft()?.reuseBaseBranch === "external",
    );
    assert.equal(await reuse.isChecked(), true);
    const draft = await page.evaluate(() => globalThis.__worktreeFixture.draft());
    assert.deepEqual(draft.existingBinding, { bindingId: "external-binding" });
    const attachments = await countAttachments();
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].params.checkoutPath, "/fixture/other-worktree");
    assert.equal(attachments[0].params.expectedBranch, "external");
  },
);

test(
  "an occupied worktree base offers reuse and a separate checkout",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?occupiedBranch${width === 390 ? "&english" : ""}`,
      );
      const controls = page.getByTestId("draft-execution-controls");
      await controls.getByTestId("draft-execution-mode").click();
      await page
        .getByRole("option", { name: width === 390 ? "Worktree" : "独立工作树", exact: true })
        .click();
      const trigger = controls.getByTestId("worktree-base-trigger");
      await trigger.click();
      const picker = page.getByTestId("worktree-base-picker");
      const branch = picker.getByTestId("git-branch-row").filter({ hasText: "worktree/task" });
      assert.equal(await picker.getByRole("switch").count(), 0);
      await branch.click();
      const reuse = branch.getByRole("switch");
      await reuse.waitFor();
      assert.equal(await picker.getByRole("switch").count(), 1);
      assert.equal(await reuse.isChecked(), false);
      let draft = await page.evaluate(() => globalThis.__worktreeFixture.draft());
      assert.equal(draft.baseRef, "worktree/task");
      assert.equal(draft.existingBinding, undefined);
      await reuse.click();
      await page.waitForFunction(() => globalThis.__worktreeFixture.draft()?.reuseBaseBranch);
      assert.equal(await reuse.isChecked(), true);
      assert.match(
        await controls.getByTestId("draft-checkout-intent").innerText(),
        /沿用现有工作树|Reuse existing worktree/,
      );
      draft = await page.evaluate(() => globalThis.__worktreeFixture.draft());
      assert.deepEqual(draft.existingBinding, {
        bindingId: "binding",
        bindingOwnerTaskId: "orphan",
      });
      assert.equal(draft.baseRef, undefined);
      await reuse.press("Space");
      assert.equal(await reuse.isChecked(), false);
      assert.match(
        await controls.getByTestId("draft-checkout-intent").innerText(),
        /基于分支新建工作树|Create worktree from branch/,
      );
      draft = await page.evaluate(() => globalThis.__worktreeFixture.draft());
      assert.equal(draft.baseRef, "worktree/task");
      assert.equal(draft.existingBinding, undefined);
      const calls = await page.evaluate(() => globalThis.__worktreeFixture.calls);
      assert.equal(
        calls.some(({ method }) =>
          ["switchBranch", "prepare", "createWorkspace", "attachWorkspace"].includes(method),
        ),
        false,
      );
      await page.close();
    }
  },
);

test(
  "choosing a different branch in a new chat prepares an isolated worktree without switching the source",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html${width === 390 ? "?english" : ""}`,
      );
      const controls = page.getByTestId("draft-execution-controls");
      const mode = controls.getByTestId("draft-execution-mode");
      const sourceBranch = controls.getByTestId("git-branch-switcher-trigger");
      await sourceBranch.getByText("L-GO", { exact: true }).waitFor();
      await sourceBranch.click();
      await page.getByTestId("git-branch-row").filter({ hasText: "feature" }).click();
      await controls.getByTestId("worktree-base-trigger").getByText("feature").waitFor();
      let draft = await page.evaluate(() => globalThis.__worktreeFixture.draft());
      assert.equal(draft.mode, "worktree");
      assert.equal(draft.baseRef, "feature");
      await mode.click();
      await page
        .getByRole("option", { name: width === 390 ? "Source folders" : "源目录", exact: true })
        .click();
      await sourceBranch.getByText("L-GO", { exact: true }).waitFor();
      await sourceBranch.click();
      await page
        .getByRole("button", { name: width === 390 ? "New worktree branch…" : "新建工作树分支…" })
        .click();
      await page.locator("#git-branch-switcher-create-input").fill("topic/session-isolated");
      await page
        .getByRole("dialog")
        .getByRole("button", {
          name: width === 390 ? "Use branch name" : "使用分支名",
        })
        .click();
      await controls.getByTestId("worktree-base-trigger").waitFor();
      draft = await page.evaluate(() => globalThis.__worktreeFixture.draft());
      assert.equal(draft.mode, "worktree");
      assert.equal(draft.branchName, "topic/session-isolated");
      assert.equal(draft.baseRef, "L-GO");
      const calls = await page.evaluate(() => globalThis.__worktreeFixture.calls);
      assert.equal(
        calls.some(({ method }) =>
          [
            "switchBranch",
            "createBranchAndSwitch",
            "commitAndSwitchBranch",
            "prepare",
            "createWorkspace",
          ].includes(method),
        ),
        false,
      );
      await page.close();
    }
  },
);
