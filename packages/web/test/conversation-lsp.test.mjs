import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "LSP desktop deltas and mobile snapshot restore the same single expandable result",
  { timeout: 120_000 },
  async (t) => {
    const { ProductProjection } = await tsImport(
      new URL(
        "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection.ts",
        import.meta.url,
      ).href,
      import.meta.url,
    );
    const { lspToolEntry } = await tsImport(
      new URL("../../../apps/lcode-cli/packages/core/src/tool/handlers/lsp.ts", import.meta.url)
        .href,
      import.meta.url,
    );
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const sessionId = "owner-recovery-session";
    const projection = new ProductProjection(sessionId, "observed");
    let seq = 0;
    function apply(type, payload) {
      const fromSeq = seq;
      const deltas = projection.applyEvent({
        id: String(++seq),
        sessionId,
        turnId: "turn",
        traceId: "trace",
        sequenceNumber: seq,
        timestamp: new Date(100_000 + seq * 1000),
        type,
        payload,
      });
      return { fromSeq, toSeq: seq, deltas };
    }
    const input = { operation: "findReferences", file_path: "src/use.ts", line: 12, character: 19 };
    const toolCallId = "lsp-1";
    apply("turn_started", { turnNumber: 1, input: "Find references", messageId: "user" });
    apply("tool_call_scheduled", { toolCallId, toolName: "LSP", input });
    apply("tool_call_started", { toolCallId, toolName: "LSP" });
    const running = projection.getSnapshot();
    const file = `src/${"服务".repeat(40)}.ts`;
    const result = {
      operation: input.operation,
      status: "partial",
      truncated: true,
      omitted: 2,
      reasons: ["location_limit"],
      locations: [
        {
          file_path: file,
          range: { start: { line: 8, character: 3 }, end: { line: 8, character: 7 } },
        },
      ],
    };
    const done = apply("tool_call_result", {
      toolCallId,
      duration: 1,
      result: { success: true, content: lspToolEntry.formatModelContent(result) },
    });
    for (const [width, theme] of [
      [1280, "light"],
      [390, "dark"],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(
        (snapshot) => {
          window.__initialProjectedSnapshot = snapshot;
        },
        width === 1280 ? running : projection.getSnapshot(),
      );
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&theme=${theme}`,
      );
      const card = page.getByTestId("conversation-work-card");
      const toggle = card.locator("button[data-history-open]");
      await card.waitFor({ timeout: 20_000 });
      if ((await toggle.getAttribute("data-history-open")) === "false") await toggle.click();
      const button = page.getByTestId("tool-summary-trigger-lsp-1");
      await button.waitFor({ timeout: 5_000 });
      if (width === 1280) {
        await page.evaluate(
          ({ fromSeq, toSeq, deltas }) => window.__deliverProjectedDeltas(fromSeq, toSeq, deltas),
          done,
        );
      }
      await page
        .getByText(/已省略 2 个位置/)
        .first()
        .waitFor({ timeout: 5_000 });
      assert.equal(await button.count(), 1);
      assert.match(await card.innerText(), /查找引用/);
      assert.match(await card.innerText(), /use\.ts:12:19/);
      const target = page.getByText(`${file}:8:3`, { exact: true });
      for (let i = 0; i < 2; i++) {
        await button.click();
        await target.waitFor({ timeout: 5_000 });
        assert.equal(await target.count(), 1);
        assert.ok(await target.evaluate((el) => el.scrollWidth <= el.clientWidth));
        await button.click();
        await target.waitFor({ state: "hidden", timeout: 5_000 });
      }
      assert.equal(await page.evaluate(() => window.__ownerRecovery.commands.length), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
