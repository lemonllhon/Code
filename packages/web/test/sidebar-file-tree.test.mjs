import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "file tree remains accessible when the active session cannot be read",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    await t.test("only local desktop project programs offer an explicit run action", async () => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(8000);
      page.setDefaultNavigationTimeout(45000);
      const fixture = "http://127.0.0.1:" + port + "/test/fixtures/sidebar-file-tree.html?exe";
      const open = async (name) => {
        await page.evaluate((name) => {
          const f = globalThis.__sidebarFiles;
          f.open(
            name === "remote"
              ? f.remoteTargets[0]
              : name === "wsl"
                ? f.remoteTargets[2]
                : {
                    workspacePath: f.origin,
                    workspaceName: "Files",
                    temporaryExternalDirectory: name === "external",
                  },
          );
        }, name);
        await page.getByText("program.EXE", { exact: true }).waitFor();
      };
      const row = page.getByRole("treeitem").filter({ hasText: "program.EXE" });
      const run = page.getByRole("menuitem", { name: /^(Run|运行)$/ });
      const expectHidden = async (name) => {
        await page.getByText(name, { exact: true }).click({ button: "right" });
        await page.getByRole("menuitem", { name: /^(Open|打开)$/ }).waitFor();
        assert.equal(await run.count(), 0);
        await page.keyboard.press("Escape");
        await page.getByRole("menu").waitFor({ state: "hidden" });
      };
      await page.goto(fixture + "&windows&worktree&english&light");
      await page.getByTestId("unified-sidebar-tree").waitFor();
      await open("project");
      await expectHidden("folder.exe");
      await expectHidden("notes.txt");
      await expectHidden("removed.exe");
      await row.click();
      await row.press("Enter");
      assert.equal(await page.evaluate(() => globalThis.__sidebarFiles.runs.length), 0);
      await row.press("Shift+F10");
      await run.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => globalThis.__sidebarFiles.runs.length === 1);
      const workspacePath = "C:/fixture/file-project/.lcode/worktrees/checkouts/fixture";
      assert.deepEqual(await page.evaluate(() => globalThis.__sidebarFiles.runs), [
        { workspacePath, path: workspacePath + "/program.EXE" },
      ]);
      assert.equal(await page.getByText(/Could not run/).count(), 0);
      await row.click({ button: "right" });
      await run.click();
      await page
        .getByText(/Could not run/)
        .first()
        .waitFor();
      assert.equal(await page.evaluate(() => globalThis.__sidebarFiles.runs.length), 2);
      await row.click({ button: "right" });
      await run.click();
      await page.waitForFunction(() => globalThis.__sidebarFiles.runs.length === 3);
      for (const name of ["remote", "wsl", "external"]) {
        await page.getByRole("button", { name: "Back to tasks" }).click();
        await open(name);
        await expectHidden("program.EXE");
      }
      await page.goto(fixture);
      await page.getByTestId("unified-sidebar-tree").waitFor();
      await open("project");
      await expectHidden("program.EXE");
      await page.close();
    });
    for (const width of [1280, 390]) {
      await t.test(`${width}px: cold session, view switching and file errors`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 844 } });
        page.setDefaultTimeout(7000);
        page.setDefaultNavigationTimeout(45000);
        const errors = [];
        const focusWarnings = [];
        page.on("console", (message) => {
          if (message.text().includes("Blocked aria-hidden")) focusWarnings.push(message.text());
        });
        page.on("pageerror", (error) => {
          errors.push(error.message);
          t.diagnostic(error.message);
        });
        const english = width === 390;
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/sidebar-file-tree.html${english ? "?english&light" : ""}`,
        );
        await page
          .getByTestId("execution-error")
          .getByText(english ? /Could not read the session directory/ : /会话目录读取失败/)
          .waitFor();
        await page.getByTestId("unified-sidebar-tree").waitFor();
        const project = page.getByTestId("workspace-list");
        await project.locator('[role="button"]').first().hover();
        await page
          .getByRole("button", { name: english ? "Show files" : "查看文件", exact: true })
          .click();
        const back = page.getByRole("button", {
          name: english ? "Back to tasks" : "返回任务",
          exact: true,
        });
        await back.waitFor();
        await back.focus();
        await page.getByText("local.ts", { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => globalThis.__sidebarFiles.facts.newTasks), 0);
        assert.equal(
          await page.evaluate(() => globalThis.__sidebarFiles.activeTask()),
          "cold-session",
        );
        for (const mode of ["projects", "worktrees", "chats"]) {
          await back.click();
          assert.equal(
            await page.evaluate(() => Boolean(document.activeElement?.closest("[inert]"))),
            false,
            "hidden file tree must release keyboard focus",
          );
          const labels = english
            ? { projects: "Projects", worktrees: "Worktrees", chats: "Chats" }
            : { projects: "项目", worktrees: "工作树", chats: "会话" };
          // 专注入口现位于整理菜单；空工作树分类不再单独显示标题按钮。
          await page.getByTestId("sidebar-organize").click();
          await page
            .getByRole("menuitem", { name: english ? "Show content" : "显示内容", exact: true })
            .click();
          await page.getByRole("menuitemradio", { name: labels[mode], exact: true }).click();
          await page
            .locator("[data-sidebar-organize-menu][role=menu]")
            .waitFor({ state: "hidden" });
          await page.evaluate(() =>
            globalThis.__sidebarFiles.open({
              workspacePath: "/fixture/other",
              workspaceName: "Other",
            }),
          );
          await page.getByText("local.ts", { exact: true }).waitFor();
          await page.waitForFunction(
            () => globalThis.__sidebarFiles.calls.at(-1)?.path === "/fixture/other",
          );
          assert.equal(
            (await page.evaluate(() => globalThis.__sidebarFiles.calls)).at(-1).path,
            "/fixture/other",
          );
        }
        await back.click();
        await page.evaluate(() => {
          globalThis.__sidebarFiles.failFiles(true);
          globalThis.__sidebarFiles.open({
            workspacePath: "/fixture/unreadable",
            workspaceName: "Unreadable",
          });
        });
        await page.getByText("fixture file permission denied", { exact: true }).waitFor();
        await back.waitFor();
        await page.evaluate(() => globalThis.__sidebarFiles.failFiles(false));
        await page
          .getByRole("button", { name: english ? "Refresh file tree" : "刷新文件树", exact: true })
          .click();
        await page.getByText("local.ts", { exact: true }).waitFor();
        await back.click();
        await page.getByTestId("unified-sidebar-tree").waitFor({ state: "visible" });
        assert.equal(
          await page.evaluate(() => globalThis.__sidebarFiles.activeTask()),
          "cold-session",
        );
        assert.deepEqual(errors, []);
        assert.deepEqual(
          focusWarnings,
          [],
          "switching file/task panels must not hide focused controls",
        );
        await page.close();
      });
    }
    await t.test("a known worktree binding still maps files without a live session", async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-file-tree.html?worktree`);
      await page
        .getByTestId("execution-error")
        .getByText(/会话目录读取失败/)
        .waitFor();
      await page.evaluate(() =>
        globalThis.__sidebarFiles.open({
          workspacePath: "/fixture/file-project",
          workspaceName: "Tree",
        }),
      );
      await page.getByText("local.ts", { exact: true }).waitFor();
      assert.equal(
        (await page.evaluate(() => globalThis.__sidebarFiles.calls)).at(-1).path,
        "/fixture/file-project/.lcode/worktrees/checkouts/fixture",
      );
      await page.getByRole("button", { name: "返回任务", exact: true }).click();
      const checkout = "/fixture/file-project/.lcode/worktrees/checkouts/fixture";
      await page.evaluate(
        (workspacePath) => globalThis.__sidebarFiles.open({ workspacePath }),
        checkout,
      );
      await page.getByText("local.ts", { exact: true }).waitFor();
      await page.getByRole("button", { name: "刷新文件树", exact: true }).click();
      assert.equal(
        (await page.evaluate(() => globalThis.__sidebarFiles.calls)).at(-1).path,
        checkout,
      );
      await page.getByRole("button", { name: "返回任务", exact: true }).click();
      await page.close();
    });
    await t.test("pending session reads do not block browsing", async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-file-tree.html?pending`);
      await page.waitForFunction(() => globalThis.__sidebarFiles?.facts.sessionReads > 0);
      await page.evaluate(() =>
        globalThis.__sidebarFiles.open({ workspacePath: "/fixture/other", workspaceName: "Other" }),
      );
      await page.getByText("local.ts", { exact: true }).waitFor();
      assert.equal(await page.getByTestId("execution-error").textContent(), "pending");
      await page.getByRole("button", { name: "返回任务", exact: true }).click();
      await page.close();
    });
    await t.test(
      "same-path remote targets keep their attachment and disconnected targets never read locally",
      async () => {
        const page = await browser.newPage();
        page.setDefaultTimeout(7000);
        page.setDefaultNavigationTimeout(45000);
        await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-file-tree.html`);
        await page
          .getByTestId("execution-error")
          .getByText(/会话目录读取失败/)
          .waitFor();
        for (const index of [0, 1]) {
          await page.evaluate(
            (index) =>
              globalThis.__sidebarFiles.open(globalThis.__sidebarFiles.remoteTargets[index]),
            index,
          );
          await page.getByText(`remote-${index === 0 ? "a" : "b"}.ts`, { exact: true }).waitFor();
          const call = (await page.evaluate(() => globalThis.__sidebarFiles.calls)).at(-1);
          assert.deepEqual(call, {
            endpoint: `remote-${index === 0 ? "a" : "b"}`,
            path: "/fixture/file-project",
          });
        }
        const before = await page.evaluate(() => globalThis.__sidebarFiles.calls.length);
        await page.evaluate(() => {
          globalThis.__sidebarFiles.disconnect("remote-b");
          globalThis.__sidebarFiles.open(globalThis.__sidebarFiles.remoteTargets[1]);
        });
        await page.getByText("LCODE_REMOTE_WORKSPACE_DISCONNECTED", { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => globalThis.__sidebarFiles.calls.length), before);
        await page.getByRole("button", { name: "返回任务", exact: true }).click();
        assert.equal(await page.evaluate(() => globalThis.__sidebarFiles.facts.newTasks), 0);
        await page.close();
      },
    );
  },
);
