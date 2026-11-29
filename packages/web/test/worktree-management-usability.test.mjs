import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "worktree settings create from details, persist naming language and delete missing checkouts",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const url = `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html`;
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${url}?managedProject`);
      await page.evaluate(() => globalThis.__worktreeFixture.openSettings());
      await page.getByTestId("worktree-settings-details").waitFor();
      await page.getByRole("button", { name: "新建工作树", exact: true }).click();
      await page.getByTestId("worktree-create-branch").fill("feature/manual");
      const environment = page.getByRole("combobox", { name: "运行环境", exact: true });
      assert.match(await environment.innerText(), /托管环境/);
      if (width === 390) {
        await environment.click();
        await page.getByRole("option", { name: "本机环境", exact: true }).click();
      }
      await page.getByTestId("worktree-create-submit").click();
      await page.getByTestId("worktree-create-preview").waitFor();
      assert.match(
        await page.getByTestId("worktree-create-preview").innerText(),
        width === 390 ? /本机环境/ : /托管环境/,
      );
      assert.equal(
        await page.evaluate(() =>
          globalThis.__worktreeFixture.calls.some((c) => c.method === "createWorkspace"),
        ),
        false,
      );
      await page.getByTestId("worktree-create-confirm").click();
      await page.getByTestId("worktree-create-success").waitFor();
      const calls = await page.evaluate(() => globalThis.__worktreeFixture.calls);
      const request = calls.find((c) => c.method === "createWorkspace").params;
      assert.equal(request.workspacePath, "/fixture/repo");
      assert.equal(request.branchName, "feature/manual");
      assert.equal(request.environmentPolicy, width === 390 ? "local" : "managed");
      assert.equal("taskId" in request, false);
      assert.equal(
        calls.some((c) => c.method === "createSession"),
        false,
      );
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "返回列表", exact: true }).click();
      await page.getByRole("tab", { name: "常规", exact: true }).click();
      const language = page.getByRole("combobox", { name: "自动生成工作树名称", exact: true });
      await language.click();
      await page.getByRole("option", { name: "English", exact: true }).click();
      await page.waitForFunction(() =>
        globalThis.__worktreeFixture.calls.some(
          (c) => c.method === "updateManagementSettings" && c.params.nameLanguage === "en",
        ),
      );
      await page.reload();
      await page.evaluate(() => globalThis.__worktreeFixture.openSettings("create"));
      await page.getByTestId("worktree-create-branch").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("tab", { name: "常规", exact: true }).click();
      assert.equal(await language.innerText(), "English");
      await language.click();
      await page.getByRole("option", { name: "中文", exact: true }).click();
      await page.waitForFunction(() =>
        globalThis.__worktreeFixture.calls.some(
          (c) => c.method === "updateManagementSettings" && c.params.nameLanguage === "zh",
        ),
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );

      await page.goto(`${url}?missingCheckout`);
      await page.evaluate(() => globalThis.__worktreeFixture.openSettings("delete"));
      await page.getByTestId("worktree-discard-dialog").waitFor();
      assert.match(
        await page.getByTestId("worktree-discard-dialog").innerText(),
        /聊天记录也会删除/,
      );
      await page.evaluate(() => {
        globalThis.__worktreeFixture.failArchive = true;
      });
      await page.getByTestId("worktree-discard-confirm").click();
      await page.getByTestId("worktree-discard-dialog").getByRole("alert").waitFor();
      await page.evaluate(() => {
        globalThis.__worktreeFixture.failArchive = false;
      });
      await page.getByTestId("worktree-discard-confirm").click();
      await page.getByTestId("worktree-discard-dialog").waitFor({ state: "detached" });
      await page.getByTestId("worktree-settings-list").waitFor({ state: "attached" });
      assert.equal(await page.getByTestId("worktree-settings-list").getByRole("button").count(), 0);
      const deletion = await page.evaluate(() =>
        globalThis.__worktreeFixture.calls.filter((c) => c.method === "archive"),
      );
      assert.equal(deletion.length, 2);
      // UI 每次确认生成动作 ID；已受理的删除 journal 由真实 Host 冻结（另有真实 Git 重试回归）。
      assert.equal(deletion[0].params.bindingId, deletion[1].params.bindingId);
      assert.deepEqual(deletion[1].params.discard, {
        branch: "worktree/task",
        checkoutPath: "/fixture/worktrees/task",
      });
    }
    assert.deepEqual(errors, []);
  },
);

test(
  "tree menus route create and delete to the original project identity",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultNavigationTimeout(45000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html`);
    const tree = page.locator('[data-binding-id="remote-tree"]');
    await tree.click({ button: "right" });
    await page.getByRole("menuitem", { name: "新建工作树", exact: true }).click();
    const create = await page.evaluate(() => globalThis.__sidebarOrganization.settingsTarget());
    assert.equal(create.action, "create");
    assert.equal(create.bindingId, undefined);
    assert.equal(create.workspacePath, "/fixture/repo");
    assert.equal(
      create.workspaceIdentity,
      await page.evaluate(() => globalThis.__sidebarOrganization.identity),
    );
    await tree.click({ button: "right" });
    await page.getByRole("menuitem", { name: "删除工作树", exact: true }).click();
    const deletion = await page.evaluate(() => globalThis.__sidebarOrganization.settingsTarget());
    assert.equal(deletion.action, "delete");
    assert.equal(deletion.bindingId, "remote-tree");
    assert.equal(deletion.workspaceIdentity, create.workspaceIdentity);
  },
);
