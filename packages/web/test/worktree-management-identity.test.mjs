import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "late workset deletion refresh cannot replace another selected project's list",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?managementAudit&linkedFilters&lateDeletion`,
    );
    await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
    await page.getByRole("button", { name: "返回列表", exact: true }).click();
    await page.getByRole("tab", { name: "工作集", exact: true }).click();
    await page.evaluate(() => {
      globalThis.__worktreeManagementAudit.holdDeletion = true;
    });
    await page
      .getByTestId("worktree-settings-execution-sets")
      .getByRole("button", { name: /Atlas collaboration/ })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除整个工作集…", exact: true }).click();
    await page
      .getByTestId("execution-set-delete-confirm")
      .getByTestId("confirm-dialog-confirm")
      .click();
    await page.waitForFunction(() =>
      globalThis.__worktreeFixture.calls.some((c) => c.method === "set.delete"),
    );
    const project = page.getByRole("combobox", { name: "项目", exact: true });
    await project.click();
    await page.getByRole("option", { name: "Saved project", exact: true }).click();
    const list = page.getByTestId("worktree-settings-list");
    await page
      .getByTestId("worktree-settings-execution-sets")
      .getByRole("button", { name: /Saved workset/ })
      .waitFor();
    await page.evaluate(() => globalThis.__worktreeManagementAudit.releaseDeletion());
    await page.waitForFunction(() => globalThis.__worktreeManagementAudit.deletionCompleted);
    assert.equal(await project.innerText(), "Saved project");
    await page.getByRole("tab", { name: "工作树", exact: true }).click();
    await list.getByRole("button", { name: /Saved checkout/ }).waitFor();
    assert.equal(await list.getByRole("button").count(), 1);
    await page.getByRole("tab", { name: "工作集", exact: true }).click();
    await page
      .getByTestId("worktree-settings-execution-sets")
      .getByRole("button", { name: /Saved workset/ })
      .waitFor();
  },
);

test(
  "management keeps explicit projects sharing a directory and scopes their worksets",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    t.after(() => page.close());
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?managementAudit&draftSettings`,
      );
      await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
      await page.getByRole("button", { name: "返回列表", exact: true }).click();
      const project = page.getByRole("combobox", { name: "项目", exact: true });
      await project.click();
      await page.getByRole("option", { name: "Edge independent", exact: true }).click();
      await page.waitForFunction(() =>
        document.querySelector('[aria-label="项目"]')?.textContent.includes("Edge independent"),
      );
      assert.equal(await page.getByTestId("worktree-settings-execution-sets").count(), 0);
      assert.equal(await page.getByTestId("worktree-settings-list").getByRole("button").count(), 0);
      const scope = page.getByRole("combobox", { name: "管理范围", exact: true });
      await scope.click();
      await page.getByRole("option", { name: "此 Host 的全部项目", exact: true }).click();
      await page.getByRole("tab", { name: "工作集", exact: true }).click();
      await page
        .getByTestId("worktree-settings-execution-sets")
        .getByText("Atlas collaboration", { exact: true })
        .waitFor();
      assert.equal(await project.innerText(), "Edge independent");
      await scope.click();
      await page.getByRole("option", { name: "当前目录", exact: true }).click();
      await project.click();
      await page.getByRole("option", { name: "Atlas suite", exact: true }).click();
      await page
        .getByTestId("worktree-settings-execution-sets")
        .getByText("Atlas collaboration", { exact: true })
        .waitFor();
      assert.equal(await project.innerText(), "Atlas suite");
    }
  },
);
