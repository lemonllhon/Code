import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "new chat can select and leave a shared execution set before admission",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const mobile of [false, true]) {
      const page = await browser.newPage({ viewport: { width: mobile ? 390 : 1280, height: 850 } });
      page.setDefaultTimeout(10000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?draftSettings&executionSets${mobile ? "&english" : ""}`,
      );
      const mode = page.getByTestId("draft-execution-mode");
      const selectMode = async (name) => {
        await mode.click();
        await page.getByRole("option", { name, exact: true }).click();
      };
      await selectMode(mobile ? "Workset" : "工作集");
      const sets = page.getByTestId("draft-execution-set");
      await sets.getByText("前后端登录联调", { exact: true }).waitFor();
      await mkdir(".artifacts/draft-execution-set", { recursive: true });
      await page.getByTestId("draft-composer-header").screenshot({
        path: `.artifacts/draft-execution-set/${mobile ? "mobile-en" : "desktop-zh"}.png`,
      });
      await sets.click();
      assert.equal(
        await page.getByRole("option", { name: "Other project", exact: true }).count(),
        0,
      );
      assert.equal(
        await page.getByRole("option", { name: "Archived set", exact: true }).count(),
        0,
      );
      await page.getByRole("option", { name: "Second set", exact: true }).focus();
      await page.keyboard.press("Enter");
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.draft())).executionSetId,
        "c".repeat(32),
      );
      assert.equal(await page.getByTestId("project-execution-settings").count(), 0);
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.calls)).filter((call) =>
          ["prepare", "settings.update", "switchBranch"].includes(call.method),
        ).length,
        0,
      );
      await selectMode(mobile ? "Source folders" : "源目录");
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.draft())).executionSetId,
        undefined,
      );
      await page.evaluate(() =>
        globalThis.__worktreeFixture.chooseDraft({
          mode: "worktree",
          executionSetId: "a".repeat(32),
        }),
      );
      await sets.waitFor();
      assert.equal(await mode.isEnabled(), true, "sidebar preset is mutable");
      await selectMode(mobile ? "Worktree" : "独立工作树");
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.draft())).executionSetId,
        undefined,
      );
      await selectMode(mobile ? "Workset" : "工作集");
      await page.evaluate(() => globalThis.__worktreeFixture.begin());
      assert.equal(await mode.isDisabled(), true);
      assert.equal(await sets.isDisabled(), true);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await page.close();
    }
  },
);

test(
  "workset choices handle empty, failed and archived lists without replacing the draft",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?draftSettings&executionSets`,
    );
    const mode = page.getByTestId("draft-execution-mode");
    await mode.click();
    await page.getByRole("option", { name: "工作集", exact: true }).click();
    await page.evaluate(() => globalThis.__worktreeFixture.archiveSet());
    await page.getByRole("alert").filter({ hasText: "所选工作集当前不可用" }).waitFor();
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.draft())).executionSetId,
      "a".repeat(32),
    );
    await page.getByTestId("draft-execution-set").click();
    assert.equal(
      await page.getByRole("option", { name: "前后端登录联调", exact: true }).count(),
      0,
    );
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      globalThis.__worktreeFixture.setListMode = "failed";
      globalThis.__worktreeFixture.invalidate();
    });
    const error = page.getByRole("alert").filter({ hasText: "fixture-set-list-failed" });
    await error.waitFor();
    await page.evaluate(() => {
      globalThis.__worktreeFixture.setListMode = "empty";
    });
    await error.getByRole("button", { name: "重试", exact: true }).click();
    await error.waitFor({ state: "detached" });
    await mode.click();
    assert.equal(
      await page.getByRole("option", { name: "工作集", exact: true }).getAttribute("aria-disabled"),
      "true",
    );
    await page.getByText("当前项目没有可用工作集。", { exact: true }).waitFor();
    await page.getByRole("option", { name: "源目录", exact: true }).click();
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.draft())).executionSetId,
      undefined,
    );
  },
);

test(
  "late local workset results cannot enter another workspace identity",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?draftSettings&executionSets`,
    );
    await page.waitForFunction(() =>
      globalThis.__worktreeFixture.calls.some((call) => call.method === "sets.list"),
    );
    await page.evaluate(() => {
      globalThis.__worktreeFixture.holdSetList = true;
      globalThis.__worktreeFixture.invalidate();
    });
    await page.waitForFunction(
      () =>
        globalThis.__worktreeFixture.calls.filter((call) => call.method === "sets.list").length >=
        2,
    );
    await page.evaluate(() => globalThis.__worktreeFixture.chooseScope("remote:test"));
    await page.waitForFunction(() =>
      globalThis.__worktreeFixture.calls.some(
        (call) => call.method === "sets.list" && call.params.workspaceIdentity === "remote:test",
      ),
    );
    await page.evaluate(() => globalThis.__worktreeFixture.releaseSetList());
    await page.getByTestId("draft-execution-mode").click();
    assert.equal(
      await page.getByRole("option", { name: "工作集", exact: true }).getAttribute("aria-disabled"),
      "true",
    );
    assert.equal(await page.getByTestId("draft-execution-set").count(), 0);
    assert.equal(
      await page.evaluate(() => globalThis.__worktreeFixture.draft("remote:test")),
      undefined,
    );
  },
);
