import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("空答续写耗尽后可在原会话继续，保留未发送的草稿", { timeout: 120_000 }, async (t) => {
  const { ProductProjection } = await tsImport(
    new URL(
      "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection.ts",
      import.meta.url,
    ).href,
    import.meta.url,
  );
  const { createContinuationExhaustedError } = await tsImport(
    new URL(
      "../../../apps/lcode-cli/packages/core/src/runtime/methods/turn-output-token-continuation.ts",
      import.meta.url,
    ).href,
    import.meta.url,
  );
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const sessionId = "owner-recovery-session";
  const projection = new ProductProjection(sessionId, "observed");
  let seq = 0;
  function apply(type, payload) {
    return projection.applyEvent({
      id: String(++seq),
      sessionId,
      turnId: "first",
      traceId: "trace",
      sequenceNumber: seq,
      timestamp: new Date(),
      type,
      payload,
    });
  }
  projection.seedConfig({
    provider: "custom",
    model: "demo",
    modelSelection: { providerId: "custom", modelId: "demo" },
  });
  apply("turn_started", { turnNumber: 1, input: "Original task", messageId: "user" });
  const running = projection.getSnapshot();
  const { persistedError } = createContinuationExhaustedError({
    kind: "incomplete_empty",
    stopKind: "blank",
    finishReason: "stop",
  });
  const deltas = apply("turn_error", { error: { type: "ModelError", ...persistedError.data } });
  const failed = projection.getSnapshot();
  for (const width of [1280, 390]) {
    const mobile = width === 390;
    const label = mobile ? "Continue" : "继续";
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: mobile });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.addInitScript(
        (value) => {
          window.__initialProjectedSnapshot = value;
        },
        mobile ? failed : running,
      );
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery${mobile ? "&english&remoteControl" : ""}`,
      );
      const banner = page.locator("[data-error-code]");
      if (!mobile) {
        await page.getByText("Original task", { exact: true }).waitFor();
        await page.evaluate(
          ({ fromSeq, toSeq, deltas }) => window.__deliverProjectedDeltas(fromSeq, toSeq, deltas),
          { fromSeq: running.seq, toSeq: failed.seq, deltas },
        );
      }
      await banner.waitFor();
      assert.match(await banner.innerText(), mobile ? /progress.*saved/i : /进度已保留/);
      assert.ok(await banner.evaluate((node) => node.scrollWidth <= node.clientWidth));
      const action = banner.getByRole("button", { name: label, exact: true });
      const editor = page.getByTestId("v4-composer-input");
      assert.match(await editor.innerText(), /Existing draft/);
      if (mobile) await action.tap();
      else await action.press("Enter");
      await banner.waitFor({ state: "detached" });
      assert.deepEqual(
        await page.evaluate(() =>
          window.__ownerRecovery.commands
            .filter((command) => command.type === "sendText")
            .map((command) => [command.sessionId, command.payload.text]),
        ),
        [[sessionId, label]],
      );
      assert.match(await editor.innerText(), /Existing draft/);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});
