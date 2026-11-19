import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "execution priorities and fixed project choices agree with actual first-send envelopes",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const url = `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?projectless&execution-priority`;
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(12_000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const openProject = () =>
        page.getByRole("button", { name: "Project draft", exact: true }).click();
      const input = page.getByTestId("v4-composer-input");
      const send = page.getByTestId("v4-composer-send");
      const mode = page.getByTestId("draft-execution-mode");
      const header = page.getByTestId("draft-execution-controls").locator("..");
      const project = header.getByTestId("composer-workspace-trigger");
      const headerLayout = async (location) => {
        const [headerBox, inputBox, projectBox, modeBox, locationBox] = await Promise.all(
          [header, input, project, mode, location].map((control) => control.boundingBox()),
        );
        const center = (box) => box.y + box.height / 2;
        return {
          height: headerBox.height,
          inputOffset: inputBox.y - headerBox.y,
          sameRow: [projectBox, locationBox].every(
            (box) => Math.abs(center(box) - center(modeBox)) <= 1,
          ),
        };
      };
      const sent = async (text) => {
        await input.fill(text);
        await send.click();
        const result = await page.waitForFunction(
          (text) =>
            window.__projectlessSend.commands.find(
              ({ payload }) => payload.firstInput?.text === text,
            )?.payload.execution,
          text,
        );
        return result.jsonValue();
      };
      try {
        await page.goto(url);
        await openProject();
        const checking = header.getByText("正在检查执行位置…", { exact: true });
        await checking.waitFor();
        await input.fill("A project message");
        assert.equal(await send.isDisabled(), true);
        assert.equal(await header.getByTestId("project-execution-settings").count(), 0);
        assert.equal(await page.evaluate(() => window.__projectlessSend.commands.length), 0);
        await page.evaluate(() => document.fonts.ready);
        const loadingLayout = await headerLayout(checking);
        await page.evaluate(() => window.__projectlessSend.resolveLocations());
        const ready = header.getByTestId("draft-execution-set");
        await ready.getByText("前后端登录联调", { exact: true }).waitFor();
        const readyLayout = await headerLayout(ready);
        assert.deepEqual(
          loadingLayout,
          readyLayout,
          `${width}px header must not move after checking`,
        );
        assert.equal(readyLayout.sameRow, true);
        assert.equal((await sent("A project message")).executionSetId, "a".repeat(32));
        await page.evaluate(() => window.__projectlessSend.archiveWorkset());
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="draft-execution-mode"]').textContent ===
            "独立工作树",
        );
        const fallback = await sent("After archiving");
        assert.equal(fallback.mode, "worktree");
        assert.equal(fallback.executionSetId, undefined);
        await page.evaluate(() => window.__projectlessSend.blockTree());
        await page.getByRole("button", { name: "Projectless draft", exact: true }).click();
        await openProject();
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="draft-execution-mode"]').textContent === "源目录",
        );
        assert.equal((await sent("No reusable checkout")).mode, "local");

        await page.goto(url + "&execution-fixed");
        await openProject();
        await page.getByText("工作集当前不可用，请手动改选执行位置。", { exact: true }).waitFor();
        await input.fill("Manual source instead");
        assert.equal(await send.isDisabled(), true);
        await mode.click();
        assert.equal(await page.getByRole("option", { name: "工作集", exact: true }).count(), 0);
        await page.getByRole("option", { name: "源目录", exact: true }).click();
        assert.equal((await sent("Manual source instead")).mode, "local");
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    }
  },
);

async function assertMenuAbove(page, trigger) {
  const menu = page.getByRole("listbox");
  await menu.waitFor();
  const [buttonBox, menuBox] = await Promise.all([trigger.boundingBox(), menu.boundingBox()]);
  assert.ok(menuBox.y + menuBox.height <= buttonBox.y + 1, "menu opens above its button");
  const viewport = page.viewportSize();
  assert.ok(menuBox.y >= 0 && menuBox.x >= 0 && menuBox.x + menuBox.width <= viewport.width);
  await mkdir(".artifacts/draft-execution-set", { recursive: true });
  await page.screenshot({
    path: `.artifacts/draft-execution-set/menu-${await trigger.getAttribute("data-testid")}-${viewport.width}.png`,
    animations: "disabled",
  });
}

test(
  "empty and loading workset modes stay hidden and reappear when ready",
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
      await mode.click();
      const option = page.getByRole("option", { name: mobile ? "Workset" : "工作集", exact: true });
      await option.waitFor();
      await page.evaluate(() => {
        globalThis.__worktreeFixture.holdSetList = true;
        globalThis.__worktreeFixture.invalidate();
      });
      await option.waitFor({ state: "detached" });
      assert.equal(
        await page
          .getByRole("option", { name: mobile ? "Workset" : "工作集", exact: true })
          .count(),
        0,
      );
      await page.evaluate(() => {
        globalThis.__worktreeFixture.setListMode = "empty";
        globalThis.__worktreeFixture.holdSetList = false;
        globalThis.__worktreeFixture.releaseSetList();
      });
      await page.keyboard.press("Escape");
      await mode.click();
      assert.equal(await option.count(), 0);
      assert.equal(
        await page
          .getByText(
            mobile ? "No worksets are available for this project." : "当前项目没有可用工作集。",
            { exact: true },
          )
          .count(),
        0,
      );
      await mkdir(".artifacts/draft-execution-set", { recursive: true });
      await page.screenshot({
        path: `.artifacts/draft-execution-set/empty-mode-${mobile ? "mobile-en" : "desktop-zh"}.png`,
      });
      await page.evaluate(() => {
        globalThis.__worktreeFixture.setListMode = "archived";
        globalThis.__worktreeFixture.invalidate();
      });
      await page.keyboard.press("Escape");
      await mode.click();
      assert.equal(await option.count(), 0, "archived-only projects have no workset mode");
      await page.evaluate(() => {
        globalThis.__worktreeFixture.setListMode = "ready";
        globalThis.__worktreeFixture.invalidate();
      });
      await option.waitFor();
      assert.equal(await option.getAttribute("aria-disabled"), null);
      assert.equal(
        await page.evaluate(() => globalThis.__worktreeFixture.draft()?.executionSetId),
        undefined,
      );
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.calls)).filter((call) =>
          ["prepare", "settings.update", "switchBranch"].includes(call.method),
        ).length,
        0,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await page.close();
    }
  },
);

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
        await assertMenuAbove(page, mode);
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
      await assertMenuAbove(page, sets);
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
      await mode.click();
      await page
        .getByText(
          mobile
            ? "Choose where the new chat runs. Change it before sending."
            : "选择新会话的工作位置，发送前可更改。",
          { exact: true },
        )
        .waitFor();
      assert.equal(
        await page.getByTestId("draft-execution-mode-source").innerText(),
        mobile ? "Using project defaults" : "使用项目默认设置",
      );
      await page.keyboard.press("Escape");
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
    assert.equal(await page.getByRole("option", { name: "工作集", exact: true }).count(), 0);
    assert.equal(await page.getByText("当前项目没有可用工作集。", { exact: true }).count(), 0);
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
    assert.equal(await page.getByRole("option", { name: "工作集", exact: true }).count(), 0);
    assert.equal(await page.getByTestId("draft-execution-set").count(), 0);
    assert.equal(
      await page.evaluate(() => globalThis.__worktreeFixture.draft("remote:test")),
      undefined,
    );
  },
);
