import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "worktree settings manage saved multi-directory projects and collaborative bindings on desktop and mobile",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const artifactDir = process.env.LCODE_TEST_ARTIFACT_DIR;
    if (artifactDir) await mkdir(artifactDir, { recursive: true });
    const context = await browser.newContext(
      artifactDir
        ? {
            recordVideo: { dir: artifactDir, size: { width: 1280, height: 900 } },
          }
        : {},
    );
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(45000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    for (const width of [1280, 390]) {
      const english = width === 390;
      await page.setViewportSize({ width, height: 900 });
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?managementAudit&draftSettings${english ? "&english" : ""}`,
      );
      await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
      await page.getByTestId("worktree-settings-details").waitFor();
      await page
        .getByRole("button", { name: english ? "Back to list" : "返回列表", exact: true })
        .click();
      const project = page.getByRole("combobox", {
        name: english ? "Project" : "项目",
        exact: true,
      });
      assert.equal(await project.innerText(), "Atlas suite");
      if (artifactDir) {
        await project.click();
        await page.getByRole("option", { name: "Saved project", exact: true }).waitFor();
        await page.screenshot({ path: join(artifactDir, `project-options-${width}.png`) });
        await page.keyboard.press("Escape");
      }
      const list = page.getByTestId("worktree-settings-list");
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="worktree-settings-list"]')
            ?.querySelectorAll("button").length === 4,
      );
      const member = page.getByRole("combobox", {
        name: english ? "Directory for settings and new worktrees" : "配置与新建工作树的目录",
        exact: true,
      });
      await member.click();
      await page.getByRole("option", { name: "/fixture/api", exact: true }).click();
      await list.getByRole("button", { name: /Collaborative 1/ }).click();
      const details = page.getByTestId("worktree-management-content");
      await details.getByText("feature/member-1", { exact: true }).waitFor();
      assert.match(await details.innerText(), /\/fixture\/api\/\.lcode\/worktrees\/task/);
      assert.ok(
        await page.evaluate(() =>
          globalThis.__worktreeFixture.calls.some(
            (call) =>
              call.method === "getBinding" &&
              call.params.bindingId === "5".repeat(32) &&
              call.params.workspacePath === "/fixture/api",
          ),
        ),
      );
      const set = page.getByTestId("worktree-settings-execution-set");
      await set
        .getByText(/Atlas collaboration/)
        .first()
        .waitFor();
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.equal(await page.getByTestId("worktree-open-commit-review").count(), 0);
      assert.equal(
        await details
          .getByRole("button", { name: english ? "Delete worktree" : "删除工作树", exact: true })
          .count(),
        0,
      );
      if (artifactDir)
        await set.screenshot({ path: join(artifactDir, `collaboration-management-${width}.png`) });
      const archiveName = english ? "Archive collaboration set…" : "归档整个工作集…";
      await set.getByRole("button", { name: archiveName, exact: true }).click();
      const confirm = page.getByTestId("execution-set-archive-confirm");
      await confirm.getByRole("button", { name: archiveName, exact: true }).click();
      await confirm.waitFor({ state: "detached" });
      const restoreName = english ? "Restore collaboration set" : "恢复整个工作集";
      await set.getByRole("button", { name: restoreName, exact: true }).click();
      await set.getByRole("button", { name: archiveName, exact: true }).waitFor();
      assert.equal(await page.getByRole("alert").count(), 0);
      const calls = await page.evaluate(() => globalThis.__worktreeFixture.calls);
      assert.equal(calls.filter((call) => call.method === "set.archive").length, 1);
      assert.equal(calls.filter((call) => call.method === "set.restore").length, 1);
      assert.equal(
        calls.some((call) => call.method === "archive"),
        false,
        "set lifecycle never archives one repository",
      );
      assert.equal(
        calls.find((call) => call.method === "set.archive").params.workspacePath,
        "/fixture/repo",
      );
      await page
        .getByRole("button", { name: english ? "Create worktree" : "新建工作树", exact: true })
        .click();
      await page.getByTestId("worktree-create-branch").waitFor();
      assert.match(await page.getByRole("dialog").innerText(), /\/fixture\/api/);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page
        .getByRole("button", { name: english ? "Back to list" : "返回列表", exact: true })
        .click();
      const search = page.getByRole("textbox", {
        name: english ? "Search worktrees" : "搜索工作树",
        exact: true,
      });
      await search.fill("/fixture/api");
      assert.equal(await list.getByRole("button").count(), 1);
      await search.fill("does-not-exist");
      await page
        .getByText(
          english
            ? "No matching worktrees. Try another search."
            : "没有匹配的工作树，请调整搜索条件。",
          { exact: true },
        )
        .waitFor();
      await project.click();
      await page.getByRole("option", { name: "Saved project", exact: true }).click();
      assert.equal(await list.getByRole("button").count(), 0);
      await project.click();
      await page.getByRole("option", { name: "Atlas suite", exact: true }).click();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="worktree-settings-list"]')
            ?.querySelectorAll("button").length === 4,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      if (process.env.LCODE_TEST_ARTIFACT_DIR) {
        await mkdir(process.env.LCODE_TEST_ARTIFACT_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.LCODE_TEST_ARTIFACT_DIR, `worktree-projects-${width}.png`),
          fullPage: true,
        });
      }
    }
    assert.deepEqual(errors, []);
    await context.close();
  },
);

test(
  "settings refresh recovers configuration errors and rejects late results after scope switching",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(45000);
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?managementAudit&settingsReadFailure`,
    );
    await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
    await page.getByTestId("worktree-settings-details").waitFor();
    await page.getByRole("button", { name: "返回列表", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "fixture-settings-unavailable" }).waitFor();
    await page.evaluate(() => {
      globalThis.__worktreeManagementAudit.failSettings = false;
    });
    await page.getByRole("button", { name: "刷新状态", exact: true }).click();
    await page.getByTestId("worktree-general-settings").waitFor();
    assert.equal(
      await page.getByRole("spinbutton", { name: "保留工作树数量", exact: true }).inputValue(),
      "2",
    );
    await page.evaluate(() => {
      globalThis.__worktreeManagementAudit.holdSettings = true;
    });
    const scope = page.getByRole("combobox", { name: "设置与清理范围", exact: true });
    await scope.click();
    await page.getByRole("option", { name: "此 Host 的全部项目", exact: true }).click();
    await page.waitForFunction(() =>
      globalThis.__worktreeFixture.calls.some(
        (call) => call.method === "getManagementSettings" && call.params === undefined,
      ),
    );
    await page.evaluate(() => {
      globalThis.__worktreeManagementAudit.holdSettings = false;
    });
    await scope.click();
    await page.getByRole("option", { name: "当前目录", exact: true }).click();
    await page.getByTestId("worktree-general-settings").waitFor();
    await page.evaluate(() => globalThis.__worktreeManagementAudit.releaseSettings());
    assert.equal(
      await page.getByRole("spinbutton", { name: "保留工作树数量", exact: true }).inputValue(),
      "2",
    );
    await page.evaluate(() => {
      globalThis.__worktreeManagementAudit.holdSave = true;
    });
    await page.getByRole("spinbutton", { name: "保留工作树数量", exact: true }).fill("5");
    await page
      .getByTestId("worktree-general-settings")
      .getByRole("button", { name: "保存", exact: true })
      .click();
    await page.waitForFunction(() =>
      globalThis.__worktreeFixture.calls.some((call) => call.method === "updateManagementSettings"),
    );
    const member = page.getByRole("combobox", { name: "配置与新建工作树的目录", exact: true });
    await member.click();
    await page.getByRole("option", { name: "/fixture/api", exact: true }).click();
    await page.getByTestId("worktree-general-settings").waitFor();
    await page.evaluate(() => {
      globalThis.__worktreeManagementAudit.holdSave = false;
      globalThis.__worktreeManagementAudit.releaseSave();
    });
    assert.equal(
      await page.getByRole("spinbutton", { name: "保留工作树数量", exact: true }).inputValue(),
      "2",
    );
    const save = await page.evaluate(() =>
      globalThis.__worktreeFixture.calls.find((call) => call.method === "updateManagementSettings"),
    );
    assert.equal(save.params.scope.workspacePath, "/fixture/repo");
    await page.evaluate(() => {
      globalThis.__worktreeManagementAudit.failPath = "/fixture/api";
    });
    await page.getByRole("button", { name: "刷新状态", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "api: fixture-member-unavailable" }).waitFor();
    assert.equal(
      await page.getByTestId("worktree-settings-list").getByRole("button").count(),
      4,
      "failed member reads preserve known bindings",
    );
    const project = page.getByRole("combobox", { name: "项目", exact: true });
    await project.click();
    await page.getByRole("option", { name: "Saved project", exact: true }).click();
    assert.equal(
      await page.getByRole("alert").count(),
      0,
      "another project's failure never follows selection",
    );
    assert.equal(await page.getByTestId("worktree-settings-list").getByRole("button").count(), 0);
  },
);
