import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "preparation decisions keep the original input, show mode-specific choices and resume once after verification",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    await mkdir(".artifacts/worktree-recovery", { recursive: true });
    for (const mobile of [false, true]) {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/worktree-recovery.html${mobile ? "?english&managed&remote" : ""}`,
      );
      const card = page.getByTestId("worktree-recovery-actions");
      await card
        .getByRole("button", { name: mobile ? "Repair with AI" : "AI 修复", exact: true })
        .waitFor();
      const original = await page.evaluate(
        () => globalThis.__recoveryFixture.draft().creationEnvelope,
      );
      await card
        .getByText(mobile ? "Instructions or commands" : "补充说明或命令", { exact: true })
        .click();
      await card
        .getByRole("textbox", {
          name: mobile ? "Repair instructions for AI" : "给 AI 的修复说明",
          exact: true,
        })
        .fill("检查项目版本，保留业务修改");
      assert.equal(
        await card.getByRole("button", { name: /Skip setup|跳过准备/ }).count(),
        mobile ? 0 : 1,
      );
      await card
        .getByRole("button", { name: mobile ? "Repair with AI" : "AI 修复", exact: true })
        .click();
      await page.waitForFunction(() =>
        globalThis.__recoveryFixture.calls.some((call) => call.action === "repair-admitted"),
      );
      let draft = await page.evaluate(() => globalThis.__recoveryFixture.draft());
      assert.equal(draft.retryRevision ?? 0, 0);
      assert.deepEqual(draft.creationEnvelope, original);
      const admitted = await page.evaluate(() =>
        globalThis.__recoveryFixture.calls.find((call) => call.action === "repair-admitted"),
      );
      assert.equal(admitted.path, "/fixture/worktrees/frontend");
      assert.equal(admitted.policy, mobile ? "managed" : "local");
      assert.equal(admitted.instructions, "检查项目版本，保留业务修改");
      await page.screenshot({
        path: `.artifacts/worktree-recovery/${mobile ? "mobile-managed" : "desktop-local"}-repairing.png`,
      });
      await page.evaluate(() => globalThis.__recoveryFixture.completeRepair());
      await page.waitForFunction(() => globalThis.__recoveryFixture.draft().retryRevision === 1);
      draft = await page.evaluate(() => globalThis.__recoveryFixture.draft());
      assert.deepEqual(draft.creationEnvelope, original);
      assert.equal(await card.count(), 0);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        true,
      );
      assert.deepEqual(errors, []);
      await page.screenshot({
        path: `.artifacts/worktree-recovery/${mobile ? "mobile-managed" : "desktop-local"}.png`,
      });
      await page.close();
    }
  },
);

test(
  "late repair admission stays on its original workspace and releases its background lease",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/worktree-recovery.html?realExecutor`);
    await page
      .getByTestId("worktree-recovery-actions")
      .getByRole("button", { name: "AI 修复", exact: true })
      .click();
    await page.waitForFunction(() =>
      globalThis.__recoveryFixture.calls.some((call) => call.action === "repair-command"),
    );
    const original = await page.evaluate(
      () => globalThis.__recoveryFixture.draft().creationEnvelope,
    );
    await page.getByRole("button", { name: "Switch scope", exact: true }).click();
    await page.getByTestId("worktree-recovery-actions").waitFor({ state: "detached" });
    await page.evaluate(() => globalThis.__repairScopeFixture.releaseAck());
    await page.waitForFunction(() =>
      globalThis.__recoveryFixture.calls.some((call) => call.action === "repair-lease"),
    );
    assert.equal(await page.getByTestId("repair-visible").innerText(), "none");
    assert.deepEqual(await page.evaluate(() => globalThis.__repairScopeFixture.shown), []);
    await page.evaluate(() => globalThis.__repairScopeFixture.complete());
    await page.waitForFunction(() => globalThis.__repairScopeFixture.released === 1);
    const commands = await page.evaluate(() =>
      globalThis.__recoveryFixture.calls.filter((call) => call.action === "repair-command"),
    );
    assert.equal(commands.length, 1);
    assert.equal(commands[0].command.payload.workspaceId, "/fixture/frontend");
    assert.ok(commands[0].command.commandId.startsWith("preparation-repair:"));
    assert.equal(
      commands[0].command.payload.firstInput.text.includes(original.payload.firstInput.text),
      false,
    );
    assert.deepEqual(
      await page.evaluate(() => globalThis.__recoveryFixture.draft().creationEnvelope),
      original,
    );
    await page.close();
  },
);
