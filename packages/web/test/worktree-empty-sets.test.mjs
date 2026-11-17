import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "settings permanently delete nonempty worksets with cancel and retry",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const english = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(10000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?managementAudit&draftSettings${english ? "&english" : ""}`,
      );
      await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
      await page
        .getByRole("button", { name: english ? "Back to list" : "返回列表", exact: true })
        .click();
      const deleteLabel = english ? "Delete collaboration set…" : "删除整个工作集…";
      const member = page
        .getByTestId("worktree-settings-list")
        .getByRole("button", { name: /Collaborative 0/ });
      await member.click({ button: "right" });
      await page.getByRole("menuitem", { name: deleteLabel, exact: true }).click();
      await page
        .getByTestId("execution-set-delete-confirm")
        .getByRole("button", { name: english ? "Cancel" : "取消", exact: true })
        .click();
      await page
        .getByTestId("worktree-settings-execution-sets")
        .getByRole("button", { name: /Atlas collaboration/ })
        .click();
      const remove = page.getByRole("button", { name: deleteLabel, exact: true });
      await remove.click();
      let dialog = page.getByTestId("execution-set-delete-confirm");
      await dialog.evaluate(async (element) => {
        await Promise.all(
          element.getAnimations({ subtree: true }).map((animation) => animation.finished),
        );
      });
      await mkdir(".artifacts/worktree-set-deletion", { recursive: true });
      await page.screenshot({ path: `.artifacts/worktree-set-deletion/confirmation-${width}.png` });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await dialog.getByRole("button", { name: english ? "Cancel" : "取消", exact: true }).click();
      assert.equal(
        await page.evaluate(
          () => globalThis.__worktreeFixture.calls.filter((c) => c.method === "set.delete").length,
        ),
        0,
      );
      await page.evaluate(() => {
        globalThis.__worktreeManagementAudit.failDeletion = true;
      });
      await remove.click();
      await dialog.getByTestId("confirm-dialog-confirm").click();
      await page.getByRole("alert").filter({ hasText: "fixture-set-delete-failed" }).waitFor();
      await page.evaluate(() => {
        globalThis.__worktreeManagementAudit.failDeletion = false;
      });
      await remove.click();
      await dialog.getByTestId("confirm-dialog-confirm").click();
      await page.getByTestId("worktree-settings-set-details").waitFor({ state: "detached" });
      assert.equal(await page.getByTestId("worktree-settings-execution-sets").count(), 0);
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="worktree-settings-list"]')
            ?.querySelectorAll("button").length === 1,
      );
      const calls = await page.evaluate(() =>
        globalThis.__worktreeFixture.calls.filter((c) => c.method === "set.delete"),
      );
      assert.equal(calls[0].params.operationId, calls[1].params.operationId);
      assert.equal(calls[1].params.workspacePath, "/fixture/repo");
      await page.close();
    }
  },
);

test(
  "empty archived worksets are visible, searchable and removable independently of bindings",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const english = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(10000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?managementAudit&emptySet${english ? "&english" : ""}`,
      );
      await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
      await page.getByTestId("worktree-settings-details").waitFor();
      await page
        .getByRole("button", { name: english ? "Back to list" : "返回列表", exact: true })
        .click();
      const sets = page.getByTestId("worktree-settings-execution-sets");
      const row = sets.getByRole("button", { name: /实现简单问候交互/ });
      await row.waitFor();
      await page
        .getByRole("textbox", { name: english ? "Search worktrees" : "搜索工作树", exact: true })
        .fill("实现简单");
      assert.equal(await sets.getByRole("button").count(), 1);
      assert.equal(await page.getByTestId("worktree-settings-list").getByRole("button").count(), 0);
      await mkdir(".artifacts/worktree-empty-sets", { recursive: true });
      await page.screenshot({ path: join(".artifacts/worktree-empty-sets", `list-${width}.png`) });
      await row.click();
      const details = page.getByTestId("worktree-settings-set-details");
      const remove = details.getByRole("button", {
        name: english ? "Delete empty workset record" : "删除空工作集记录",
        exact: true,
      });
      await page.screenshot({
        path: join(".artifacts/worktree-empty-sets", `details-${width}.png`),
      });
      await remove.click();
      let confirmation = page.getByTestId("execution-set-delete-empty-confirm");
      await confirmation
        .getByRole("button", { name: english ? "Cancel" : "取消", exact: true })
        .click();
      await confirmation.waitFor({ state: "detached" });
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.calls)).filter(
          (call) => call.method === "set.deleteEmpty",
        ).length,
        0,
      );
      await page.evaluate(() => {
        globalThis.__worktreeManagementAudit.failEmptyDeletion = true;
      });
      await remove.click();
      await page
        .getByTestId("execution-set-delete-empty-confirm")
        .getByTestId("confirm-dialog-confirm")
        .click();
      await details.getByRole("alert").filter({ hasText: "fixture-empty-delete-failed" }).waitFor();
      await page.evaluate(() => {
        globalThis.__worktreeManagementAudit.failEmptyDeletion = false;
      });
      await remove.click();
      await page
        .getByTestId("execution-set-delete-empty-confirm")
        .getByTestId("confirm-dialog-confirm")
        .click();
      await details.waitFor({ state: "detached" });
      await page.evaluate(() => globalThis.__worktreeManagementAudit.replayEmptySet());
      assert.equal(await page.getByText("实现简单问候交互", { exact: true }).count(), 0);
      const deletes = (await page.evaluate(() => globalThis.__worktreeFixture.calls)).filter(
        (call) => call.method === "set.deleteEmpty",
      );
      assert.equal(deletes.length, 2);
      assert.equal(deletes[1].params.executionSetId, "f".repeat(32));
      assert.equal(deletes[1].params.workspacePath, "/fixture/repo");
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await page.close();
    }
  },
);

test(
  "a legacy Host lists empty archived sets without advertising deletion",
  { timeout: 60000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?managementAudit&emptySet&legacySetHost`,
    );
    await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
    await page.getByTestId("worktree-settings-details").waitFor();
    await page.getByRole("button", { name: "返回列表", exact: true }).click();
    await page
      .getByTestId("worktree-settings-execution-sets")
      .getByRole("button", { name: /实现简单问候交互/ })
      .click();
    await page.getByTestId("worktree-settings-set-details").waitFor();
    assert.equal(
      await page.getByRole("button", { name: "删除空工作集记录", exact: true }).count(),
      0,
    );
  },
);
