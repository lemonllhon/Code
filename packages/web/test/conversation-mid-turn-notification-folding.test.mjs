import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "recovered mid-turn work stays inside the card above the file summary",
  { timeout: 120_000 },
  async (t) => {
    const bootstrap = new URL(
      "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/",
      import.meta.url,
    );
    const { synthesizeEventsFromMessages } = await tsImport(
      new URL("transcript-hydration.ts", bootstrap).href,
      import.meta.url,
    );
    const { ProductProjection } = await tsImport(
      new URL("product-projection.ts", bootstrap).href,
      import.meta.url,
    );
    const sessionId = "owner-recovery-session";
    const work = (id, description, time) => ({
      info: {
        id,
        role: "assistant",
        parentID: "user",
        time: { created: time, completed: time + 1 },
      },
      parts: [
        { id: `${id}-narration`, type: "text", text: `Starting step: ${description}.` },
        {
          id,
          type: "tool",
          callID: id,
          tool: "Bash",
          state: {
            status: "completed",
            input: { command: "git status", description },
            output: "ok",
            time: { start: time, end: time + 1 },
          },
        },
      ],
    });
    const messages = [
      {
        info: { id: "user", role: "user", time: { created: 1 } },
        parts: [{ type: "text", text: "Build release" }],
      },
      work("baseline", "Check release baseline", 2),
      {
        info: {
          id: "notice",
          role: "user",
          source: "background_task",
          visibility: "model-only",
          time: { created: 4 },
          metadata: {
            inputPresentation: "task_notification_steer",
            originMeta: { workId: "worker", title: "Worker ready", backgroundSource: "bash" },
          },
        },
        parts: [{ type: "text", text: "Background result" }],
      },
      work("worktree", "Prepare release worktree", 5),
      {
        info: {
          id: "final",
          role: "assistant",
          parentID: "user",
          time: { created: 7, completed: 8 },
        },
        parts: [{ type: "text", id: "reply", text: "Release prepared." }],
      },
    ];
    const fileChangeSummariesByMessageId = new Map([
      [
        "user",
        {
          files: 1,
          additions: 6,
          deletions: 0,
          items: [{ path: "release.md", additions: 6, deletions: 0 }],
        },
      ],
    ]);
    const projection = new ProductProjection(sessionId, "observed");
    projection.beginHydrationReplay();
    for (const event of synthesizeEventsFromMessages(messages, {
      sessionId,
      fileChangeSummariesByMessageId,
    })) {
      projection.applyHydrationEvent(event);
    }
    projection.completeHydrationReplay();
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.addInitScript((snapshot) => {
        window.__initialProjectedSnapshot = snapshot;
      }, projection.getSnapshot());
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
      );
      const card = page.getByTestId("conversation-work-card");
      const toggle = card.locator("button[data-history-open]");
      const summary = page.getByText(/1\s*个文件已更改|1 file changed/i);
      await summary.waitFor();
      assert.equal(await page.locator("section[data-turn-id]").count(), 1);
      for (const opened of [false, true, false]) {
        if ((await toggle.getAttribute("data-history-open")) !== String(opened))
          await toggle.click();
        assert.equal(await toggle.getAttribute("data-history-open"), String(opened));
        const [cardBox, summaryBox] = await Promise.all([
          card.boundingBox(),
          summary.boundingBox(),
        ]);
        assert.ok(cardBox && summaryBox && summaryBox.y >= cardBox.y + cardBox.height);
        const history = card.locator('[data-testid^="chat-assistant-history-content"]');
        if (opened) {
          for (const phase of await card.locator('[data-work-phase-open="false"] > button').all())
            await phase.click();
          assert.match(
            await card.innerText(),
            /Starting step: Check release baseline\.[\s\S]*Starting step: Prepare release worktree\./,
          );
        } else {
          assert.equal(await history.filter({ visible: true }).count(), 0);
          assert.equal(
            await page
              .getByText("Starting step: Prepare release worktree.", { exact: true })
              .filter({ visible: true })
              .count(),
            0,
          );
        }
      }
      await page.close();
    }
  },
);
