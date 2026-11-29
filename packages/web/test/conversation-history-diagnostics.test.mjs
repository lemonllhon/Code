import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "historical diagnostics distinguish Robocopy completion from Git parameter rejection",
  { timeout: 120000 },
  async (t) => {
    const { ProductProjection } = await tsImport(
      new URL(
        "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection.ts",
        import.meta.url,
      ).href,
      import.meta.url,
    );
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const [copyCode, commandName] of [
      [3, "robocopy"],
      [8, "ROBOCOPY.EXE"],
    ]) {
      const sessionId = "owner-recovery-session";
      const projection = new ProductProjection(sessionId, "observed");
      let seq = 0;
      function apply(type, payload) {
        projection.applyEvent({
          id: String(++seq),
          sessionId,
          turnId: "copy-turn",
          traceId: "trace",
          sequenceNumber: seq,
          timestamp: new Date(100_000 + seq * 1000),
          type,
          payload,
        });
      }
      apply("turn_started", { turnNumber: 1, input: "Sync and verify assets", messageId: "user" });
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

      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await page.addInitScript((snapshot) => {
        window.__initialProjectedSnapshot = snapshot;
      }, projection.getSnapshot());
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
      );
      const history = page.locator("button[data-history-open]").first();
      await history.getByText(/Verify assets/).waitFor();
      await history.hover();
      const hint = page.getByRole("tooltip");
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
  },
);
