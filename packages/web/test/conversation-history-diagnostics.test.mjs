import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function startHistoricalWorkFixture(t) {
  const { ProductProjection } = await tsImport(
    new URL(
      "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection.ts",
      import.meta.url,
    ).href,
    import.meta.url,
  );
  const { browser, port } = await startWorkflowProgressBrowser(t);
  return () => {
    const sessionId = "owner-recovery-session";
    const projection = new ProductProjection(sessionId, "observed");
    const startedAt = Date.now() - 20_000;
    let seq = 0;
    function apply(type, payload) {
      return projection.applyEvent({
        id: String(++seq),
        sessionId,
        turnId: "diagnostics-turn",
        traceId: "trace",
        sequenceNumber: seq,
        timestamp: new Date(startedAt + seq * 1000),
        type,
        payload,
      });
    }
    return {
      apply,
      async deliver(page, type, payload) {
        const deltas = apply(type, payload);
        await page.evaluate(
          ({ fromSeq, toSeq, deltas }) => window.__deliverProjectedDeltas(fromSeq, toSeq, deltas),
          { fromSeq: seq - 1, toSeq: seq, deltas },
        );
      },
      async openPage(options = { viewport: { width: 1280, height: 800 } }) {
        const page = await browser.newPage(options);
        await page.addInitScript((snapshot) => {
          window.__initialProjectedSnapshot = snapshot;
        }, projection.getSnapshot());
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
          { waitUntil: "commit" },
        );
        return page;
      },
    };
  };
}

async function expandWorkPhases(page, history) {
  await history.click();
  // 工作记录和各阶段分别折叠，展开外层后，工具详情仍要经过阶段入口才能挂载。
  const phases = page.locator("[data-work-phase-open] > button");
  await phases.first().waitFor();
  for (const phase of await phases.all()) {
    if ((await phase.getAttribute("aria-expanded")) === "false") await phase.click();
  }
}

test(
  "historical diagnostics distinguish failed checks from tool parameter rejection",
  { timeout: 180000 },
  async (t) => {
    const createWork = await startHistoricalWorkFixture(t);
    const unavailable =
      "Tool is not exposed in this request. Call ToolSearch first, then use the tool in the next model request.";
    for (const [code, message, reason] of [
      ["todo_review_required", "Review the checklist first.", "本次未执行，当前步骤仅更新待办"],
      ["fault.runtime.toolFailed", unavailable, "本次未执行，该步骤未开放此工具"],
      ["fault.runtime.toolFailed", unavailable + " Command failed.", null],
    ]) {
      await t.test(
        reason ?? "real command failure still warns after a successful retry",
        async () => {
          const { apply, openPage, deliver } = createWork();
          const command = {
            toolName: "Bash",
            input: { description: "Verify release inputs", command: "verify-fixture" },
          };
          apply("turn_started", {
            turnNumber: 1,
            input: "Verify release inputs",
            messageId: "user",
          });
          apply("tool_call_scheduled", { toolCallId: "first", ...command });
          const error = { type: code, message };
          if (code === "todo_review_required") {
            const live = await openPage();
            const card = live.getByTestId("conversation-work-card").first();
            await card.waitFor({ timeout: 60_000 });
            await deliver(live, "tool_call_error", { toolCallId: "first", error });
            await card
              .getByText(/本次未执行|执行失败/)
              .first()
              .waitFor();
            const liveText = await card.innerText();
            assert.ok(liveText.includes(reason), liveText);
            assert.doesNotMatch(liveText, /执行失败|自动重试/);
            await live.close();
          } else {
            // 冷恢复把旧错误还原为失败的 tool_call_result，并使用通用错误码。
            apply("tool_call_result", {
              toolCallId: "first",
              duration: 1,
              result: { success: false, content: message, error },
            });
          }
          apply("tool_call_scheduled", { toolCallId: "second", ...command });
          apply("tool_call_result", {
            toolCallId: "second",
            duration: 1,
            result: { success: true, content: "Fixture verified." },
          });
          apply("turn_complete", {
            response: "Fixture checked.",
            tokenCount: 0,
            toolCallCount: 2,
            duration: 5_000,
            resultType: "success",
          });
          const page = await openPage();
          const history = page.locator("button[data-history-open]").first();
          await history.getByText(/Verify release inputs/).waitFor({ timeout: 60_000 });
          const warning = page.getByRole("button", { name: "工作记录有异常详情", exact: true });
          if (reason) {
            assert.equal(await warning.count(), 0);
            assert.match(await history.innerText(), /已执行 1 步/);
          } else {
            await warning.first().hover();
            const hint = page.getByRole("tooltip");
            await hint.waitFor();
            assert.match(await hint.innerText(), /执行失败/);
          }
          await expandWorkPhases(page, history);
          const first = page.locator('[data-tool-call-id="first"]');
          await first.waitFor();
          const detail = await first.innerText();
          if (reason) {
            assert.ok(detail.includes(reason), detail);
            assert.doesNotMatch(detail, /执行失败|自动重试/);
          } else {
            assert.doesNotMatch(detail, /本次未执行/);
            assert.equal(await first.getAttribute("data-status"), "failed");
          }
          const second = page.locator('[data-tool-call-id="second"]');
          assert.equal(await second.getAttribute("data-status"), "completed");
          await second.getByRole("button").first().click();
          await second.getByText("Fixture verified.", { exact: true }).waitFor();
          await page.close();
        },
      );
    }
    await t.test("Robocopy completion and Git parameter rejection", async () => {
      for (const [copyCode, commandName] of [
        [3, "robocopy"],
        [8, "ROBOCOPY.EXE"],
      ]) {
        const { apply, openPage } = createWork();
        apply("turn_started", {
          turnNumber: 1,
          input: "Sync and verify assets",
          messageId: "user",
        });
        const copyOutput = `${commandName} exit: ${copyCode}`;
        apply("tool_call_scheduled", {
          toolCallId: "copy",
          toolName: "Bash",
          input: { description: "Sync assets", command: "sync-assets" },
        });
        apply("tool_call_result", {
          toolCallId: "copy",
          duration: 1,
          result: { success: true, content: copyOutput },
        });
        apply("tool_call_scheduled", {
          toolCallId: "git",
          toolName: "Git",
          input: { action: "ls-remote", url: "https://example.invalid/repository.git" },
        });
        apply("tool_call_error", {
          toolCallId: "git",
          error: {
            type: "fault.runtime.toolFailed",
            message:
              "InputValidationError: Git failed due to the following issue:\nAn unexpected parameter `url` was provided",
          },
        });
        apply("tool_call_scheduled", {
          toolCallId: "verify",
          toolName: "Bash",
          input: { description: "Verify assets", command: "verify-assets" },
        });
        apply("tool_call_result", {
          toolCallId: "verify",
          duration: 1,
          result: { success: true, content: "Hashes checked" },
        });
        apply("turn_complete", {
          response: "Assets checked.",
          tokenCount: 0,
          toolCallCount: 3,
          duration: 6_000,
          resultType: "success",
        });

        const page = await openPage();
        const history = page.locator("button[data-history-open]").first();
        await history
          .getByText(copyCode === 3 ? /已完成任务/ : /Verify assets/)
          .waitFor({ timeout: 60_000 });
        await history.hover();
        const hint = page.getByRole("tooltip");
        assert.equal(await hint.count(), 0);
        const warning = page.getByRole("button", { name: "工作记录有异常详情", exact: true });
        // 参数拒绝后继续成功时，折叠态只保留真实失败。原始参数诊断仍可展开查阅。
        if (copyCode === 3) assert.equal(await warning.count(), 0);
        else {
          await warning.first().hover();
          await hint.waitFor();
          const diagnostic = await hint.innerText();
          assert.match(diagnostic, /此前步骤「Sync assets」中，ROBOCOPY\.EXE 返回退出码 8/);
          assert.doesNotMatch(diagnostic, /此前操作「Git」/);
        }
        await expandWorkPhases(page, history);
        const rejected = page.locator('[data-tool-call-id="git"]');
        await rejected.getByRole("button").first().click();
        await rejected
          .getByText(/An unexpected parameter `url` was provided/)
          .first()
          .waitFor();
        const copy = page.locator('[data-tool-call-id="copy"]');
        await copy.getByRole("button").first().click();
        await copy.getByText(copyOutput, { exact: true }).waitFor();
        await page.close();
      }
    });
    await t.test("rejected context read and real release check exit after retry", async () => {
      const { apply, openPage } = createWork();
      apply("turn_started", { turnNumber: 1, input: "Check release state", messageId: "user" });
      apply("tool_call_scheduled", {
        toolCallId: "context-rejected",
        toolName: "ReadSessionContext",
        input: { sessionId: "sess_fixture", query: "release history", projectMemberId: "fixture" },
      });
      apply("tool_call_error", {
        toolCallId: "context-rejected",
        error: {
          type: "fault.runtime.toolFailed",
          message:
            "InputValidationError: ReadSessionContext failed due to the following issue: An unexpected parameter `projectMemberId` was provided",
        },
      });
      apply("tool_call_scheduled", {
        toolCallId: "context-retry",
        toolName: "ReadSessionContext",
        input: { sessionId: "sess_fixture", query: "release history" },
      });
      apply("tool_call_result", {
        toolCallId: "context-retry",
        duration: 1,
        result: { success: true, content: "Retrieved release context." },
      });
      apply("tool_call_scheduled", {
        toolCallId: "release-check",
        toolName: "Bash",
        input: {
          description: "Inspect current release and workspace state",
          command: "check-release",
        },
      });
      apply("tool_call_result", {
        toolCallId: "release-check",
        duration: 1,
        result: { success: true, content: "release-state exit: 1" },
      });
      apply("turn_complete", {
        response: "Release checks reported a difference.",
        tokenCount: 0,
        toolCallCount: 3,
        duration: 6_000,
        resultType: "success",
      });

      const page = await openPage();
      const history = page.locator("button[data-history-open]").first();
      await history
        .getByText(/Inspect current release and workspace state/)
        .waitFor({ timeout: 60_000 });
      const desktopMoment = page.getByTestId("conversation-moment-picker").first();
      await desktopMoment.waitFor({ timeout: 10_000 });
      const desktopMetrics = await desktopMoment.evaluate((el) => {
        const span = el.querySelector("span");
        return {
          text: el.textContent?.trim(),
          clipped: span ? span.scrollWidth > span.clientWidth + 1 : false,
        };
      });
      assert.equal(desktopMetrics.text, "时刻");
      assert.equal(desktopMetrics.clipped, false);
      await page.getByRole("button", { name: "工作记录有异常详情", exact: true }).first().hover();
      const hint = page.getByRole("tooltip");
      await hint.waitFor();
      const diagnostic = await hint.innerText();
      assert.doesNotMatch(diagnostic, /此前操作「ReadSessionContext」/);
      assert.match(
        diagnostic,
        /此前步骤「Inspect current release and workspace state」中，release-state 返回退出码 1/,
      );
      await expandWorkPhases(page, history);
      const rejected = page.locator('[data-tool-call-id="context-rejected"]');
      await rejected.getByRole("button").first().click();
      await rejected.getByText("projectMemberId", { exact: true }).waitFor();
      assert.match(
        await rejected.innerText(),
        /An unexpected parameter projectMemberId was provided/,
      );
      assert.equal(
        await page.locator('[data-tool-call-id="context-retry"]').getAttribute("data-status"),
        "completed",
      );
      await page.close();

      const touch = await openPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
      const warning = touch
        .getByRole("button", { name: "工作记录有异常详情", exact: true })
        .first();
      await warning.tap({ timeout: 60_000 });
      const mobileMoment = touch.getByTestId("conversation-moment-picker").first();
      await mobileMoment.waitFor({ timeout: 10_000 });
      const mobileMetrics = await mobileMoment.evaluate((el) => {
        const span = el.querySelector("span");
        return {
          text: el.textContent?.trim(),
          clipped: span ? span.scrollWidth > span.clientWidth + 1 : false,
        };
      });
      assert.equal(mobileMetrics.text, "时刻");
      assert.equal(mobileMetrics.clipped, false);
      const details = touch.getByRole("dialog", { name: "工作记录有异常详情" });
      await details.getByText(/release-state 返回退出码 1/).waitFor();
      assert.equal(
        await touch.locator("button[data-history-open]").first().getAttribute("data-history-open"),
        "false",
      );
      await warning.tap();
      await details.waitFor({ state: "hidden" });
      await touch.close();
    });
  },
);
