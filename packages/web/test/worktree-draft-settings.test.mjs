import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "draft settings are compact, centered over their trigger and bounded on mobile",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    await mkdir(".artifacts/worktree-draft-settings", { recursive: true });
    for (const mobile of [false, true]) {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?draftSettings${mobile ? "&english" : ""}`,
      );
      const controls = page.getByTestId("draft-execution-controls");
      const trigger = controls.getByTestId("project-execution-settings");
      await trigger.click();
      const panel = page.getByTestId("draft-execution-settings-popover");
      await panel.waitFor();
      assert.equal(await panel.getByTestId("project-policy-gitCommitReviewMode").count(), 1);
      assert.equal(await panel.getByTestId("project-policy-environmentPolicy").count(), 0);
      assert.equal(
        await panel.getByTestId("project-policy-effective-gitCommitReviewMode").count(),
        0,
      );
      assert.equal(
        await panel.getByText(/这里可设置|当前生效|Only used for new worktrees/).count(),
        0,
      );
      const sourceBox = await panel.boundingBox();
      assert.ok(sourceBox.width <= 321);
      await page.keyboard.press("Escape");
      await controls.getByTestId("draft-execution-mode").click();
      await page
        .getByRole("option", { name: mobile ? "Worktree" : "独立工作树", exact: true })
        .click();
      await trigger.click();
      await panel.getByTestId("project-policy-environmentPolicy").waitFor();
      const [anchor, box] = await Promise.all([trigger.boundingBox(), panel.boundingBox()]);
      assert.ok(box.y + box.height <= anchor.y, "the panel opens above the trigger");
      assert.ok(box.height < 260, "the compact panel has no repeated explanations");
      assert.ok(box.x >= 12 && box.x + box.width <= (mobile ? 378 : 1268));
      if (!mobile) assert.ok(Math.abs(box.x + box.width / 2 - anchor.x - anchor.width / 2) < 3);
      await panel.getByTestId("project-policy-gitCommitReviewMode").click();
      await page
        .getByRole("option", { name: mobile ? "Draft only" : "仅生成草稿", exact: true })
        .click();
      await panel
        .getByTestId("project-policy-gitCommitReviewMode")
        .getByText(mobile ? "Draft only" : "仅生成草稿", { exact: true })
        .waitFor();
      assert.equal(
        await page.evaluate(
          () =>
            globalThis.__worktreeFixture.settings().projectExecutionPreferences["/fixture/repo"]
              .gitCommitReviewMode,
        ),
        "draft",
      );
      await panel.getByTestId("project-policy-environmentPolicy").click();
      await page
        .getByRole("option", { name: mobile ? "Managed environment" : "托管环境", exact: true })
        .click();
      await panel
        .getByTestId("project-policy-environmentPolicy")
        .getByText(mobile ? "Managed environment" : "托管环境", { exact: true })
        .waitFor();
      assert.equal(
        await page.evaluate(
          () =>
            globalThis.__worktreeFixture.settings().projectExecutionPreferences["/fixture/repo"]
              .environmentPolicy,
        ),
        "managed",
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await page.screenshot({
        // 真实主题由 StoreProvider 设置，避免仅改 DOM class 后被主题同步覆盖。
        path: `.artifacts/worktree-draft-settings/${mobile ? "mobile-en" : "desktop-zh"}.png`,
      });
      assert.equal(
        await page.evaluate(() => document.documentElement.classList.contains("dark")),
        !mobile,
      );
      await page.close();
    }
  },
);

test(
  "reusing a collaboration set removes an already open creation settings panel",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?draftSettings`);
    const controls = page.getByTestId("draft-execution-controls");
    await controls.getByTestId("project-execution-settings").click();
    await page.getByTestId("draft-execution-settings-popover").waitFor();
    await page.evaluate(() =>
      globalThis.__worktreeFixture.chooseDraft({
        mode: "worktree",
        executionSetId: "a".repeat(32),
      }),
    );
    await page.getByTestId("draft-execution-settings-popover").waitFor({ state: "detached" });
    assert.equal(await controls.getByTestId("project-execution-settings").count(), 0);
    assert.equal(
      (await page.evaluate(() => globalThis.__worktreeFixture.calls)).filter((call) =>
        ["prepare", "createWorkspace", "settings.update"].includes(call.method),
      ).length,
      0,
    );
  },
);
