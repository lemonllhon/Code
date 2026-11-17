import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "partial workset deletion stays readable and retries the original journal",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?managementAudit&multiChats&deletingSet`,
    );
    await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
    await page.getByRole("button", { name: "返回列表", exact: true }).click();
    await page.getByRole("tab", { name: "工作集", exact: true }).click();
    await page
      .getByTestId("worktree-settings-execution-sets")
      .getByRole("button", { name: /Atlas collaboration/ })
      .click();
    await page
      .getByTestId("worktree-settings-set-sessions")
      .getByText("chat-second", { exact: true })
      .waitFor();
    const repositories = page.getByTestId("worktree-settings-set-repositories");
    await repositories.getByText("/fixture/repo", { exact: true }).waitFor();
    await repositories.getByText("/fixture/api", { exact: true }).waitFor();
    assert.equal(await repositories.locator("li").count(), 3);
    await page.getByRole("button", { name: "继续删除工作集…", exact: true }).click();
    const dialog = page.getByTestId("execution-set-delete-confirm");
    await dialog.getByRole("button", { name: "删除整个工作集… (1)", exact: true }).click();
    await page.waitForFunction(() =>
      globalThis.__worktreeFixture.calls.some((call) => call.method === "set.delete"),
    );
    const call = await page.evaluate(() =>
      globalThis.__worktreeFixture.calls.find((item) => item.method === "set.delete"),
    );
    assert.equal(call.params.operationId, "original-delete");
    assert.equal(call.params.expectedRevision, 5);
  },
);

test(
  "management separates three tabs and shows shared members and every associated chat",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const english = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(10000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?managementAudit&linkedFilters&multiChats${english ? "&english" : ""}`,
      );
      await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
      const back = () =>
        page.getByRole("button", { name: english ? "Back to list" : "返回列表", exact: true });
      await back().click();
      const treesTab = page.getByRole("tab", {
        name: english ? "Worktrees" : "工作树",
        exact: true,
      });
      const setsTab = page.getByRole("tab", { name: english ? "Worksets" : "工作集", exact: true });
      await treesTab.waitFor();
      await setsTab.waitFor();
      assert.equal(await page.getByTestId("worktree-settings-execution-sets").count(), 0);
      const member = page
        .getByTestId("worktree-settings-list")
        .getByRole("button", { name: /Collaborative 0/ });
      await member.getByText(english ? "Workset member" : "工作集成员", { exact: true }).waitFor();
      await member.getByText(/Atlas collaboration/).waitFor();
      await member.getByText(english ? "4 chats" : "4 个会话", { exact: true }).waitFor();
      await member.click({ button: "right" });
      assert.equal(
        await page
          .getByRole("menuitem", {
            name: english ? "Delete collaboration set…" : "删除整个工作集…",
            exact: true,
          })
          .count(),
        0,
      );
      await page
        .getByRole("menuitem", { name: english ? "Manage workset" : "管理所属工作集", exact: true })
        .click();
      await page
        .getByRole("tab", { name: english ? "Worksets" : "工作集", exact: true, selected: true })
        .waitFor();
      const sessions = page.getByTestId("worktree-settings-set-sessions");
      for (const id of ["chat-first", "chat-second", "chat-released", "chat-archived"])
        await sessions.getByText(id, { exact: true }).waitFor();
      assert.equal(await sessions.locator("li").count(), 4);
      const remove = page.getByRole("button", {
        name: english ? "Delete collaboration set…" : "删除整个工作集…",
        exact: true,
      });
      await remove.click();
      const dialog = page.getByTestId("execution-set-delete-confirm");
      await dialog.getByText(english ? /4 chats/ : /4 个会话/).waitFor();
      await dialog.getByRole("button", { name: english ? "Cancel" : "取消", exact: true }).click();
      await back().click();
      await page
        .getByTestId("worktree-settings-execution-sets")
        .getByRole("button", { name: /Atlas collaboration/ })
        .waitFor();
      assert.equal(await page.getByTestId("worktree-settings-list").getByRole("button").count(), 0);
      await page.getByRole("tab", { name: english ? "General" : "常规", exact: true }).click();
      await treesTab.click();
      await page
        .getByTestId("worktree-settings-list")
        .getByRole("button", { name: /Renamed checkout/ })
        .getByText(english ? "Independent worktree" : "独立工作树", { exact: true })
        .waitFor();
      await setsTab.click();
      await mkdir(".artifacts/worktree-set-management", { recursive: true });
      await page.screenshot({ path: `.artifacts/worktree-set-management/tabs-${width}.png` });
      await page
        .getByTestId("worktree-settings-execution-sets")
        .getByRole("button", { name: /Atlas collaboration/ })
        .click();
      await page.screenshot({ path: `.artifacts/worktree-set-management/sessions-${width}.png` });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      assert.equal(
        await page.evaluate(
          () => globalThis.__worktreeFixture.calls.filter((c) => c.method === "set.delete").length,
        ),
        0,
      );
      await page.close();
    }
  },
);
