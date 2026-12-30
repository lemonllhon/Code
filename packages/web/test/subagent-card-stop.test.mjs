import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "task card targets one attempt; siblings survive live updates and restored snapshots",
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
    for (const width of [1280, 390]) {
      await t.test(`${width}px`, async () => {
        const sessionId = "owner-recovery-session";
        const projection = new ProductProjection(sessionId, "observed");
        const events = [];
        function apply(type, payload) {
          const fromSeq = events.length;
          const event = {
            eventId: `event-${fromSeq + 1}`,
            sequenceNumber: fromSeq + 1,
            timestamp: new Date(100_000 + fromSeq * 1000),
            sessionId,
            turnId: "parent",
            type,
            payload,
          };
          events.push(event);
          return { fromSeq, toSeq: events.length, deltas: projection.applyEvent(event) };
        }
        apply("turn_started", { turnNumber: 1, input: "Inspect three issues", messageId: "user" });
        for (const n of [47, 48, 49]) {
          const description = `Inspect #${n}`;
          apply("tool_call_scheduled", {
            toolName: "Agent",
            toolCallId: `call-${n}`,
            input: { description, subagent_type: "Explore" },
          });
          apply("subagent_spawned", {
            agentId: `agent-${n}`,
            agentType: "Explore",
            parentToolCallId: `call-${n}`,
            childSessionId: `child-${n}`,
            description,
            waveId: "issues",
            lifecycleId: `attempt-${n}`,
          });
        }
        async function open(snapshot) {
          const page = await browser.newPage({
            viewport: { width, height: 900 },
            hasTouch: width === 390,
          });
          await page.addInitScript((initial) => {
            window.__initialProjectedSnapshot = initial;
          }, snapshot);
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
          );
          const card = page.getByTestId("conversation-work-card");
          const history = card.locator("button[data-history-open]");
          await history.waitFor();
          if ((await history.getAttribute("data-history-open")) === "false") await history.click();
          for (const phase of await card.locator('[data-work-phase-open="false"] > button').all())
            await phase.click();
          const toggle = page.getByTestId("agent-wave-toggle-issues");
          await toggle.waitFor();
          if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
          return page;
        }
        let page = await open(projection.getSnapshot());
        try {
          const stop = page.getByTestId("subagent-stop-agent-47");
          const pills = () => page.getByTestId("agent-wave-pills-issues");
          const commands = () =>
            page.evaluate(() =>
              window.__ownerRecovery.commands.map(({ type, payload }) => ({ type, payload })),
            );
          assert.equal(await pills().locator('[data-agent-status="running"]').count(), 3);
          assert.equal(await stop.count(), 1, "active task card exposes its own stop control");
          if (width === 390) await stop.tap();
          else await stop.press("Enter");
          await page.waitForFunction(() => window.__ownerRecovery.commands.length > 0);
          assert.deepEqual(await commands(), [
            {
              type: "stopSubagentAttempt",
              payload: { workId: "agent-47", expectedAttempt: "attempt-47" },
            },
          ]);
          assert.equal(
            await pills().locator('[data-agent-status="running"]').count(),
            3,
            "command acceptance is not a terminal event",
          );
          const update = apply("subagent_stopped", {
            agentId: "agent-47",
            parentToolCallId: "call-47",
            agentType: "Explore",
            lifecycleId: "attempt-47",
            status: "stopped",
          });
          if (width === 390) {
            await page.close();
            const cold = new ProductProjection(sessionId, "observed");
            cold.beginHydrationReplay();
            for (const event of events) cold.applyHydrationEvent(event);
            cold.completeHydrationReplay();
            page = await open(cold.getSnapshot());
            assert.deepEqual(await commands(), [], "snapshot replay must not send stop again");
          } else {
            await page.evaluate(
              ({ fromSeq, toSeq, deltas }) =>
                window.__deliverProjectedDeltas(fromSeq, toSeq, deltas),
              update,
            );
          }
          await pills()
            .locator('[data-agent-status="cancelled"]')
            .getByText("Inspect #47", { exact: true })
            .waitFor();
          for (const n of [48, 49])
            await pills()
              .locator('[data-agent-status="running"]')
              .getByText(`Inspect #${n}`, { exact: true })
              .waitFor();
        } finally {
          await page.close();
        }
      });
    }
  },
);
