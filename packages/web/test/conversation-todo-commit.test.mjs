import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "the session panel keeps the last saved todo through a failed write until a clear succeeds",
  { timeout: 120_000 },
  async (t) => {
    const { ProductProjection } = await tsImport(
      new URL(
        "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection.ts",
        import.meta.url,
      ).href,
      import.meta.url,
    );
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const sessionId = "owner-recovery-session";
    const projection = new ProductProjection(sessionId, "observed");
    let seq = 0;
    function apply(type, payload) {
      return projection.applyEvent({
        id: `fixture-${++seq}`,
        sessionId,
        turnId: "turn",
        traceId: "trace",
        sequenceNumber: seq,
        timestamp: new Date(seq),
        type,
        payload,
      });
    }
    const item = { content: "Saved planning step", priority: "medium", status: "in_progress" };
    const schedule = (toolCallId, todos) =>
      apply("tool_call_scheduled", { toolCallId, toolName: "TodoWrite", input: { todos } });
    const finish = (toolCallId, success, output) =>
      apply("tool_call_result", {
        toolCallId,
        duration: 1,
        result: { success, content: JSON.stringify(output) },
      });
    apply("turn_started", { turnNumber: 1, input: "Verify saved plan", messageId: "user" });
    schedule("save", [item]);
    finish("save", true, { todos: [item] });
    await page.addInitScript((snapshot) => {
      window.__initialProjectedSnapshot = snapshot;
    }, projection.getSnapshot());
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`);
    const panel = page.locator('[data-status-section="plan"]').filter({ visible: true });
    const saved = panel.getByText(item.content, { exact: true });
    await saved.waitFor({ timeout: 20_000 });
    async function deliver(deltas) {
      await page.evaluate(
        async ({ fromSeq, toSeq, deltas }) => {
          window.__deliverProjectedDeltas(fromSeq, toSeq, deltas);
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        },
        { fromSeq: seq - 1, toSeq: seq, deltas },
      );
    }
    for (const deltas of [
      () => schedule("update", [{ ...item, status: "completed" }]),
      () => finish("update", false, "write failed"),
      () => schedule("clear", []),
    ]) {
      await deliver(deltas());
      assert.equal(await saved.isVisible(), true);
      assert.match(await panel.innerText(), /0\/1/);
    }
    await deliver(finish("clear", true, { todos: [], oldTodos: [item] }));
    await saved.waitFor({ state: "detached" });
  },
);
