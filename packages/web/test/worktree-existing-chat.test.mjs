import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "a separate project reuses an occupied workset member branch without switching source",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?occupiedBranch&memberReuse${width === 390 ? "&english" : ""}`,
      );
      const controls = page.getByTestId("draft-execution-controls");
      await controls.getByTestId("git-branch-switcher-trigger").click();
      await page.getByTestId("git-branch-row").filter({ hasText: "worktree/task" }).click();
      await controls
        .getByTestId("git-branch-switcher-trigger")
        .getByText("worktree/task", { exact: true })
        .waitFor();
      const draft = await page.evaluate(() => globalThis.__worktreeFixture.draft());
      assert.deepEqual(draft.existingBinding, { bindingId: "binding" });
      assert.equal(draft.executionSetId, undefined);
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.calls)).some((call) =>
          ["switchBranch", "createWorkspace", "settings.update"].includes(call.method),
        ),
        false,
      );
      await page.close();
    }
  },
);

test(
  "location menu only lists execution modes and clears an active worktree reuse when switching back to source",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const english = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(10000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?occupiedBranch${english ? "&english&independentReady" : ""}`,
      );
      const controls = page.getByTestId("draft-execution-controls");
      const mode = controls.getByTestId("draft-execution-mode");
      await mode.click();
      assert.deepEqual(
        await page.getByRole("option").allTextContents(),
        english ? ["Source folders", "Worktree"] : ["源目录", "工作树"],
      );
      assert.equal(await page.getByText(/复用已有工作树|Reuse an existing worktree/).count(), 0);
      await page.keyboard.press("Escape");

      await controls.getByTestId("git-branch-switcher-trigger").click();
      await page.getByTestId("git-branch-row").filter({ hasText: "worktree/task" }).click();
      await controls
        .getByTestId("git-branch-switcher-trigger")
        .getByText("worktree/task", { exact: true })
        .waitFor();
      const draft = await page.evaluate(() => globalThis.__worktreeFixture.draft());
      assert.equal(draft.existingBinding.bindingId, "binding");
      assert.equal(draft.newWorktree, false);
      assert.equal(draft.executionSetId, undefined);
      const calls = await page.evaluate(() => globalThis.__worktreeFixture.calls);
      assert.equal(
        calls.filter((call) =>
          ["switchBranch", "prepare", "createWorkspace", "settings.update"].includes(call.method),
        ).length,
        0,
      );
      await mode.click();
      assert.deepEqual(
        await page.getByRole("option").allTextContents(),
        english ? ["Source folders", "Worktree"] : ["源目录", "工作树"],
      );
      await page
        .getByRole("option", { name: english ? "Source folders" : "源目录", exact: true })
        .click();
      await page.waitForFunction(() => !globalThis.__worktreeFixture.draft()?.existingBinding);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await page.close();
    }
  },
);

test(
  "draft branch selection reuses an occupied managed worktree without switching the source branch",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    await mkdir(".artifacts/worktree-existing-chat", { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?occupiedBranch`);
    const controls = page.getByTestId("draft-execution-controls");
    await controls.getByTestId("git-branch-switcher-trigger").click();
    await page.getByTestId("git-branch-row").filter({ hasText: "worktree/task" }).click();
    const branchTrigger = controls.getByTestId("git-branch-switcher-trigger");
    await branchTrigger.getByText("worktree/task", { exact: true }).waitFor();
    assert.equal(await controls.getByTestId("project-execution-settings").count(), 0);
    assert.equal(await controls.getByTestId("draft-execution-mode").innerText(), "源目录");
    assert.equal(await controls.getByText(/共享文件|已有工作树|新会话复用所选工作树/).count(), 0);
    await controls.screenshot({ path: ".artifacts/worktree-existing-chat/selected.png" });
    const draft = await page.evaluate(() => globalThis.__worktreeFixture.draft());
    assert.deepEqual(draft.existingBinding, { bindingId: "binding", bindingOwnerTaskId: "orphan" });
    const calls = await page.evaluate(() => globalThis.__worktreeFixture.calls);
    assert.equal(
      calls.filter((call) =>
        ["switchBranch", "prepare", "createWorkspace", "settings.update"].includes(call.method),
      ).length,
      0,
    );
    await branchTrigger.click();
    assert.equal(
      await page
        .getByTestId("git-branch-row")
        .filter({ hasText: "worktree/task" })
        .getAttribute("data-checked"),
      "true",
    );
    await page.getByTestId("git-branch-row").filter({ hasText: "external" }).click();
    await page.getByText("目标分支已在其他 worktree 中被检出，当前工作区无法直接切换。").waitFor();
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.draft())).existingBinding.bindingId,
      "binding",
      "failed source branch changes retain the selected binding",
    );
    await branchTrigger.click();
    await page.getByTestId("git-branch-row").filter({ hasText: "L-GO" }).click();
    await branchTrigger.getByText("L-GO", { exact: true }).waitFor();
    await controls.getByTestId("project-execution-settings").waitFor();
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.draft())).existingBinding,
      undefined,
    );
    await controls.getByTestId("git-branch-switcher-trigger").click();
    await page.getByTestId("git-branch-row").filter({ hasText: "external" }).click();
    await page
      .getByText("目标分支已在其他 worktree 中被检出，当前工作区无法直接切换。")
      .first()
      .waitFor();
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.calls)).some(
        ({ method }) => method === "switchBranch",
      ),
      false,
    );
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.draft())).existingBinding,
      undefined,
      "unregistered external checkout is not adopted",
    );
  },
);

test(
  "source mode keeps execution options and an inline branch while reusing a worktree",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const mobile of [false, true]) {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?occupiedBranch${mobile ? "&english&independentReady" : ""}`,
      );
      const controls = page.getByTestId("draft-execution-controls");
      const modeTrigger = controls.getByTestId("draft-execution-mode");
      await modeTrigger.click();
      assert.deepEqual(
        await page.getByRole("option").allTextContents(),
        mobile ? ["Source folders", "Worktree"] : ["源目录", "工作树"],
      );
      assert.equal(
        await page.getByRole("option", { name: "worktree/task", exact: true }).count(),
        0,
      );
      assert.equal(
        await page
          .getByRole("option", { name: mobile ? "Existing worktree" : "已有工作树", exact: true })
          .count(),
        0,
      );
      await page.keyboard.press("Escape");
      const branchTrigger = controls.getByTestId("git-branch-switcher-trigger");
      await branchTrigger.click();
      await page.getByTestId("git-branch-row").filter({ hasText: "worktree/task" }).click();
      await branchTrigger.getByText("worktree/task", { exact: true }).waitFor();
      assert.equal(await controls.getByTestId("project-execution-settings").count(), 0);
      assert.equal(await modeTrigger.innerText(), mobile ? "Source folders" : "源目录");
      assert.equal(
        await controls
          .getByText(/共享文件|共有|Existing worktree|shares files|新会话复用所选工作树/)
          .count(),
        0,
      );
      const [modeBox, branchBox] = await Promise.all([
        modeTrigger.boundingBox(),
        branchTrigger.boundingBox(),
      ]);
      assert.ok(Math.abs(modeBox.y - branchBox.y) < 3, "mode and branch remain on the same row");
      await mkdir(".artifacts/worktree-existing-chat", { recursive: true });
      await controls.screenshot({
        path: `.artifacts/worktree-existing-chat/${mobile ? "source-mobile-en" : "source-desktop-zh"}.png`,
      });
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.draft())).existingBinding.bindingId,
        "binding",
      );
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.draft())).existingBinding
          .bindingOwnerTaskId,
        mobile ? undefined : "orphan",
      );
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.calls)).filter(
          (call) => call.method === "settings.update",
        ).length,
        0,
      );
      assert.equal(await controls.getByTestId("draft-execution-mode").isEnabled(), true);
      await controls.getByTestId("draft-execution-mode").click();
      await page.getByRole("option", { name: mobile ? "Worktree" : "工作树", exact: true }).click();
      await controls.getByTestId("worktree-base-trigger").waitFor();
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.draft())).existingBinding,
        undefined,
      );
      await modeTrigger.click();
      await page
        .getByRole("option", { name: mobile ? "Source folders" : "源目录", exact: true })
        .click();
      await branchTrigger.click();
      await page.getByTestId("git-branch-row").filter({ hasText: "worktree/task" }).click();
      await branchTrigger.getByText("worktree/task", { exact: true }).waitFor();
      await page.evaluate(() => globalThis.__worktreeFixture.begin());
      assert.equal(await controls.getByTestId("draft-execution-mode").isDisabled(), true);
      assert.equal(await branchTrigger.isDisabled(), true);
      const box = await controls.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= (mobile ? 391 : 1281));
      await page.close();
    }
  },
);

test(
  "branch lookup cannot modify a draft after switching workspace identity",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?occupiedBranch`);
    const controls = page.getByTestId("draft-execution-controls");
    await controls.getByTestId("git-branch-switcher-trigger").click();
    const candidate = page.getByTestId("git-branch-row").filter({ hasText: "worktree/task" });
    await candidate.waitFor();
    await page.evaluate(() => {
      globalThis.__worktreeFixture.holdList = true;
    });
    const count = await page.evaluate(
      () => globalThis.__worktreeFixture.calls.filter((call) => call.method === "list").length,
    );
    await candidate.click();
    await page.waitForFunction(
      (count) =>
        globalThis.__worktreeFixture.calls.filter((call) => call.method === "list").length > count,
      count,
    );
    await page.evaluate(() => globalThis.__worktreeFixture.chooseScope("other-workspace-identity"));
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await page.evaluate(() => {
      globalThis.__worktreeFixture.holdList = false;
      globalThis.__worktreeFixture.releaseList();
    });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await controls.getByTestId("draft-existing-worktree").count(), 0);
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.calls)).filter(
        (call) => call.method === "switchBranch",
      ).length,
      0,
    );
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.draft()))?.existingBinding,
      undefined,
    );
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.draft("other-workspace-identity")))
        ?.existingBinding,
      undefined,
    );
  },
);

test(
  "registered external worktrees are directly selectable in branch switcher without cluttering execution mode menu",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?occupiedBranch&attachedExternal`,
        );
        const controls = page.getByTestId("draft-execution-controls");
        await controls.getByTestId("draft-execution-mode").click();
        assert.deepEqual(await page.getByRole("option").allTextContents(), ["源目录", "工作树"]);
        assert.equal(await page.getByRole("option", { name: "external", exact: true }).count(), 0);
        await page.keyboard.press("Escape");

        await controls.getByTestId("git-branch-switcher-trigger").click();
        await page.getByTestId("git-branch-row").filter({ hasText: "external" }).click();
        await controls
          .getByTestId("git-branch-switcher-trigger")
          .getByText("external", { exact: true })
          .waitFor();
        assert.deepEqual(
          (await page.evaluate(() => globalThis.__worktreeFixture.draft())).existingBinding,
          { bindingId: "external-binding" },
        );
        assert.equal(
          (await page.evaluate(() => globalThis.__worktreeFixture.calls)).some(
            ({ method }) => method === "switchBranch",
          ),
          false,
        );

        await controls.getByTestId("draft-execution-mode").click();
        await page.getByRole("option", { name: "源目录", exact: true }).click();
        await page.waitForFunction(() => !globalThis.__worktreeFixture.draft()?.existingBinding);
      } finally {
        await page.close();
      }
    }
  },
);
