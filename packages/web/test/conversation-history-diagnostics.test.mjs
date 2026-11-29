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
    let seq = 0;
    return {
      apply(type, payload) {
        projection.applyEvent({
          id: String(++seq),
          sessionId,
          turnId: "diagnostics-turn",
          traceId: "trace",
          sequenceNumber: seq,
          timestamp: new Date(100_000 + seq * 1000),
          type,
          payload,
        });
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

test(
  "historical diagnostics distinguish failed checks from tool parameter rejection",
  { timeout: 180000 },
  async (t) => {
    const createWork = await startHistoricalWorkFixture(t);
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
        await history.getByText(/Verify assets/).waitFor({ timeout: 60_000 });
        await history.hover();
        const hint = page.getByRole("tooltip");
        assert.equal(await hint.count(), 0);
        await page.getByRole("button", { name: "工作记录有异常详情", exact: true }).first().hover();
        await hint.waitFor();
        const diagnostic = await hint.innerText();
        if (copyCode === 3) assert.doesNotMatch(diagnostic, /robocopy/i);
        else assert.match(diagnostic, /此前步骤「Sync assets」中，ROBOCOPY\.EXE 返回退出码 8/);
        assert.match(diagnostic, /此前操作「Git」的参数校验未通过/);
        assert.doesNotMatch(diagnostic, /此前操作「Git」执行失败/);
        await history.click();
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
      await page.getByRole("button", { name: "工作记录有异常详情", exact: true }).first().hover();
      const hint = page.getByRole("tooltip");
      await hint.waitFor();
      const diagnostic = await hint.innerText();
      assert.match(diagnostic, /此前操作「ReadSessionContext」的参数校验未通过/);
      assert.doesNotMatch(diagnostic, /此前操作「ReadSessionContext」执行失败/);
      assert.match(
        diagnostic,
        /此前步骤「Inspect current release and workspace state」中，release-state 返回退出码 1/,
      );
      await page.close();

      const touch = await openPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
      const warning = touch
        .getByRole("button", { name: "工作记录有异常详情", exact: true })
        .first();
      await warning.tap({ timeout: 60_000 });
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
