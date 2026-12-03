import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function assertInlineSettingsRows(panel) {
  await panel.evaluate(async (element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  const fields = await panel.locator("label").evaluateAll((labels) =>
    labels.map((label) => {
      const caption = label.firstElementChild.getBoundingClientRect();
      const option = label.querySelector('[data-slot="select-trigger"]').getBoundingClientRect();
      return {
        caption: { x: caption.x, y: caption.y, width: caption.width, height: caption.height },
        option: { x: option.x, y: option.y, height: option.height },
      };
    }),
  );
  assert.equal(fields.length, 2);
  for (const field of fields) {
    assert.ok(
      field.option.x >= field.caption.x + field.caption.width,
      "label stays to the left of its option",
    );
    assert.ok(
      Math.abs(
        field.caption.y + field.caption.height / 2 - field.option.y - field.option.height / 2,
      ) < 2,
      "label and option share a horizontal row",
    );
  }
  assert.ok(Math.abs(fields[0].option.x - fields[1].option.x) < 1, "option columns align");
  assert.equal(
    await panel.evaluate((element) => element.scrollWidth <= element.clientWidth),
    true,
    "settings do not overflow their panel",
  );
}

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
      await panel.evaluate(async (element) =>
        Promise.all(element.getAnimations().map((animation) => animation.finished)),
      );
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
      assert.ok(sourceBox.width <= 385);
      await page.keyboard.press("Escape");
      await controls.getByTestId("draft-execution-mode").click();
      await page
        .getByRole("option", { name: mobile ? "Worktree" : "独立工作树", exact: true })
        .click();
      await trigger.click();
      await panel.getByTestId("project-policy-environmentPolicy").waitFor();
      await assertInlineSettingsRows(panel);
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
      await page.evaluate(() =>
        document.documentElement.style.setProperty("--ui-font-size", "20px"),
      );
      await assertInlineSettingsRows(panel);
      const largeBox = await panel.boundingBox();
      assert.ok(largeBox.x >= 12 && largeBox.x + largeBox.width <= (mobile ? 378 : 1268));
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await page.screenshot({
        path: `.artifacts/worktree-draft-settings/${mobile ? "mobile-en" : "desktop-zh"}-large.png`,
      });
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

test(
  "pending capability reads never show unsupported and keep the settings anchor stable",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const unsupported of [false, true]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?draftSettings&holdCapabilities${unsupported ? "&unsupportedCapabilities" : ""}`,
      );
      await page.waitForFunction(() => globalThis.__worktreeCapabilityRead.pending().length > 0);
      await page.evaluate(() =>
        globalThis.__worktreeFixture.chooseDraft({ mode: "worktree", newWorktree: true }),
      );
      const controls = page.getByTestId("draft-execution-controls");
      const warning = controls.getByText("当前目录不支持工作树", { exact: true });
      assert.equal(await warning.count(), 0, "loading is not proof that worktrees are unsupported");
      const trigger = controls.getByTestId("project-execution-settings");
      await trigger.click();
      const panel = page.getByTestId("draft-execution-settings-popover");
      await panel.waitFor();
      // 等打开动画完成再比较能力响应前后的坐标，避免把缩放动画误判成布局位移。
      await panel.evaluate(async (element) =>
        Promise.all(element.getAnimations().map((animation) => animation.finished)),
      );
      const [beforeTrigger, beforePanel] = await Promise.all([
        trigger.boundingBox(),
        panel.boundingBox(),
      ]);
      await page.evaluate(() => globalThis.__worktreeCapabilityRead.release());
      if (unsupported) await warning.waitFor();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="draft-execution-controls"]')
            .getAttribute("aria-busy") === "false",
      );
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const [afterTrigger, afterPanel] = await Promise.all([
        trigger.boundingBox(),
        panel.boundingBox(),
      ]);
      assert.ok(
        Math.abs(beforeTrigger.x - afterTrigger.x) < 1,
        `capability changes do not move the settings button: ${JSON.stringify({ unsupported, beforeTrigger, afterTrigger })}`,
      );
      assert.ok(Math.abs(beforeTrigger.y - afterTrigger.y) < 1);
      assert.ok(Math.abs(beforePanel.x - afterPanel.x) < 1);
      assert.ok(Math.abs(beforePanel.y - afterPanel.y) < 1);
      assert.equal(await warning.count(), unsupported ? 1 : 0);
      assert.equal(
        (await page.evaluate(() => globalThis.__worktreeFixture.calls)).some((call) =>
          ["prepare", "createWorkspace", "switchBranch"].includes(call.method),
        ),
        false,
      );
      await page.close();
    }
  },
);

test(
  "late negative capability results cannot replace a different workspace identity",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?draftSettings&holdCapabilities&unsupportedCapabilities`,
    );
    await page.waitForFunction(() => globalThis.__worktreeCapabilityRead.pending().length > 0);
    await page.evaluate(() => {
      globalThis.__worktreeFixture.supported = true;
      globalThis.__worktreeFixture.chooseScope("next-workspace-identity");
    });
    await page.waitForFunction(() =>
      globalThis.__worktreeCapabilityRead.pending().includes("next-workspace-identity"),
    );
    await page.evaluate(() =>
      globalThis.__worktreeCapabilityRead.release("next-workspace-identity"),
    );
    const controls = page.getByTestId("draft-execution-controls");
    await controls.getByTestId("draft-execution-mode").click();
    const option = page.getByRole("option", { name: "独立工作树", exact: true });
    await option.click();
    await page.evaluate(() => globalThis.__worktreeCapabilityRead.release());
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await controls.getByText("当前目录不支持工作树", { exact: true }).count(), 0);
    assert.equal(await controls.getByTestId("draft-execution-mode").innerText(), "独立工作树");
    await page.close();
  },
);

test(
  "cross-device remote projects block external-host worktree probes and enable worktree once limited to one remote device",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const mobile of [false, true]) {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?draftSettings&remoteMixedDraft${mobile ? "&english" : ""}`,
      );
      await page.evaluate(() => {
        globalThis.__worktreeFixture.calls.length = 0;
        globalThis.__worktreeFixture.chooseScope(globalThis.__worktreeFixture.remoteMixedIdentity);
      });
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="draft-execution-controls"]')
            ?.getAttribute("aria-busy") === "false",
      );
      const controls = page.getByTestId("draft-execution-controls");
      assert.equal(
        await controls.getByTestId("draft-execution-mode").count(),
        0,
        "cross-device mixed project must not expose worktree mode while external member is active",
      );
      const mixedCalls = await page.evaluate(() =>
        globalThis.__worktreeFixture.calls.filter((call) => call.method === "capabilities"),
      );
      assert.equal(
        mixedCalls.some((call) => call.params?.workspacePath === "E:/local-only/repo"),
        false,
        "origin Host must never be probed for another device's folder path",
      );
      assert.equal(mixedCalls.length, 0);

      // Disable the local cross-device member -> single remote device can now create worktrees.
      await page.evaluate(() =>
        globalThis.__worktreeFixture.setRemoteMixedLocalMemberEnabled(false),
      );
      await controls.getByTestId("draft-execution-mode").waitFor();
      await controls.getByTestId("draft-execution-mode").click();
      await page
        .getByRole("option", { name: mobile ? "Worktree" : "独立工作树", exact: true })
        .click();
      await controls.getByTestId("worktree-base-trigger").waitFor();
      const remoteIdentity = await page.evaluate(
        () => globalThis.__worktreeFixture.remoteMixedIdentity,
      );
      const remoteCalls = await page.evaluate(() =>
        globalThis.__worktreeFixture.calls.filter((call) => call.method === "capabilities"),
      );
      assert.equal(
        remoteCalls.some(
          (call) =>
            call.params?.workspacePath === "/fixture/repo" &&
            call.params?.workspaceIdentity === remoteIdentity,
        ),
        true,
        "remote origin worktree capability probe must carry remote workspaceIdentity",
      );

      // Re-enable the cross-device local member while worktree mode is selected -> specific reason must be surfaced visibly.
      await page.evaluate(() =>
        globalThis.__worktreeFixture.setRemoteMixedLocalMemberEnabled(true),
      );
      await controls
        .getByRole("alert")
        .filter({ hasText: "Cross-device projects cannot use a worktree" })
        .waitFor();
      await page.close();
    }
  },
);
