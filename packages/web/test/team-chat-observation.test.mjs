import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "team-chat retries a failed model while its sibling is still running",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 860 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(12000);
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/team-chat.html`);
      const el = (id) => page.getByTestId(id);
      await el("team-chat-quick-input").fill("给 zcode-full 组建后端、前端和审查小队");
      await el("team-chat-quick-submit").click();
      await el("team-chat-quick-confirm-btn").click();
      await el("team-room-input").fill("模拟并行失败");
      await el("team-room-send-btn").click();
      const card = el("team-checkpoint-card");
      await card.getByText(/后端工程师.*执行失败/).waitFor();
      assert.ok(await card.evaluate((node) => node.scrollWidth <= node.clientWidth));
      const retry = el("team-checkpoint-retry-same-btn");
      const quick = el("team-composer-quick-continue");
      const select = el("team-checkpoint-model-select");
      const change = el("team-checkpoint-switch-resume-btn");
      await el("team-room-input").fill("模拟审批");
      await el("team-room-send-btn").click();
      const approval = page.locator('[data-testid^="team-approval-approve-"]').first();
      await approval.waitFor();
      for (const button of [retry, quick, select, change])
        assert.equal(await button.isDisabled(), true);
      await approval.click();
      await page.getByText("审批已通过并继续执行").waitFor();
      for (const button of [retry, quick, select, change])
        assert.equal(await button.isEnabled(), true, `parallel retry: ${button}`);
      assert.equal(await el("team-bind-project-toggle").isDisabled(), true);
      await (width === 320 ? quick : retry).press("Enter");
      const result = el("team-room-timeline").getByText("backend 原模型 再次失败", { exact: true });
      await result.waitFor();
      for (const button of [retry, quick, select, change])
        assert.equal(await button.isDisabled(), true);
      await page.evaluate(() => window.dispatchEvent(new Event("team-fixture:release-old-data")));
      await select.click();
      await page
        .locator(
          '[data-slot="popover-content"][data-state="open"] [data-model-option="anthropic::claude-4.5-sonnet"]',
        )
        .click();
      assert.equal(await result.count(), 1, "迟到的重试回包不能覆盖再次失败状态");
      await change.press("Enter");
      await card.waitFor({ state: "detached" });
      await el("team-room-timeline").getByText("backend claude-4.5-sonnet 已完成").waitFor();
      assert.match(await el("team-member-card-frontend").textContent(), /执行中/);
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);

test(
  "team-chat checks accepted turns without retrying and preserves undelivered approvals",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const [width, locale] of [
      [1280, "zh-CN"],
      [320, "en-US"],
    ]) {
      const en = locale === "en-US";
      const page = await browser.newPage({ viewport: { width, height: 860 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(12000);
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/team-chat.html?locale=${locale}`);
      await page.evaluate(() => {
        globalThis.observations = 0;
        window.addEventListener("team-fixture:observing", () => globalThis.observations++);
      });
      const el = (id) => page.getByTestId(id);
      await el("team-chat-quick-input").fill("给 zcode-full 拉个后端+前端+审查小队，开独立分支");
      await el("team-chat-quick-submit").click();
      await el("team-chat-quick-confirm-btn").click();
      await el("team-chat-room").waitFor();
      const checkpoint = el("team-checkpoint-card");
      let expected = 0;
      for (const kind of [
        "member_turn_timeout",
        "member_turn_unconfirmed",
        "legacy_busy",
        "mixed_busy",
      ]) {
        await el("team-room-input").fill(`模拟断点 ${kind}`);
        await el("team-room-send-btn").click();
        await checkpoint.waitFor();
        const content = await checkpoint.innerText();
        assert.match(content, en ? /original session/ : /原会话/);
        assert.match(content, en ? /won’t be sent again/ : /不会重复发送任务/);
        assert.doesNotMatch(content, /重试|换模|retry|switch model/i);
        assert.equal(await el("team-composer-quick-continue").count(), 0);
        assert.equal(await el("team-checkpoint-model-select").count(), 0);
        assert.equal(await el("team-checkpoint-switch-resume-btn").count(), 0);
        assert.equal(await el("team-member-model-select-chief").isDisabled(), true);
        assert.equal(await el("team-member-fallback-select-chief").isDisabled(), true);
        assert.ok(await checkpoint.evaluate((card) => card.scrollWidth <= card.clientWidth));
        const button = checkpoint.getByRole("button", {
          name: en ? "Check task progress" : "查看原任务进度",
        });
        if (kind === "member_turn_unconfirmed") {
          await button.press("Enter");
          await page
            .getByText(en ? /Task progress is unavailable/ : /暂时无法查看原任务进度/)
            .waitFor();
          assert.equal(await button.isEnabled(), true);
        }
        await button.press("Enter");
        await page.waitForFunction((count) => globalThis.observations === count, ++expected);
        assert.equal(await button.isDisabled(), true);
        await button.evaluate((node) => node.click());
        await page.evaluate(() =>
          window.dispatchEvent(new Event("team-fixture:finish-observation")),
        );
        await checkpoint.waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => globalThis.observations), expected);
      }
      assert.equal(
        await el("team-room-timeline").getByText("已查看原任务", { exact: true }).count(),
        expected,
      );
      await el("team-room-input").fill("模拟断点 session_busy_before_send");
      await el("team-room-send-btn").click();
      await checkpoint.waitFor();
      assert.equal(await el("team-checkpoint-model-select").count(), 0);
      await checkpoint
        .getByRole("button", { name: en ? "Retry session recovery" : "重试恢复会话" })
        .click();
      await checkpoint.waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => globalThis.observations), expected);
      await el("team-room-input").fill("模拟审批交付失败");
      await el("team-room-send-btn").click();
      const approval = page.locator('[data-testid^="team-approval-card-"]');
      await approval.first().waitFor();
      // 换段前的审批与当前回合可能共用交互编号，不能在新成员会话中再次放行。
      assert.equal(await approval.count(), 1);
      const button = approval.getByRole("button", { name: en ? "Allow Once" : "允许本次" });
      await button.click();
      await page
        .getByText(en ? /Could not confirm delivery/ : /无法确认审批决定是否送达/)
        .waitFor();
      assert.equal(await button.isEnabled(), true);
      await button.click();
      await approval.waitFor({ state: "detached" });
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
