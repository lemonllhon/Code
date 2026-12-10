import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "expanded work folds both TodoWrite phases and later action moments while keeping opening preamble folded",
  { timeout: 120000 },
  async (t) => {
    const { ProductProjection } = await tsImport(
      new URL(
        "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection.ts",
        import.meta.url,
      ).href,
      import.meta.url,
    );
    const sessionId = "owner-recovery-session";
    const projection = new ProductProjection(sessionId, "observed");
    let seq = 0;
    function apply(type, payload) {
      projection.applyEvent({
        id: String(++seq),
        sessionId,
        turnId: "turn",
        traceId: "trace",
        sequenceNumber: seq,
        timestamp: new Date(100_000 + seq * 1000),
        type,
        payload,
      });
    }
    apply("turn_started", {
      turnNumber: 1,
      input: "Run release workflow",
      messageId: "user",
    });
    // 开场旁白位于首个 TodoWrite 阶段前，展开工作区后应折叠进首个时刻，不裸露在顶部。
    apply("model_streaming", {
      kind: "text_delta",
      delta: "Opening preamble before the first checklist.",
      done: false,
      assistantMessageId: "msg-preamble",
    });
    apply("model_streaming", {
      kind: "text_end",
      delta: "",
      done: false,
      assistantMessageId: "msg-preamble",
    });
    apply("tool_call_scheduled", {
      toolCallId: "todo-1",
      toolName: "TodoWrite",
      input: {
        todos: [
          {
            id: "t1",
            content: "Confirm baseline",
            activeForm: "Confirming baseline",
            status: "in_progress",
          },
        ],
      },
    });
    apply("tool_call_result", {
      toolCallId: "todo-1",
      duration: 1,
      result: { success: true, content: "OK" },
    });
    apply("tool_call_scheduled", {
      toolCallId: "bash-1",
      toolName: "Bash",
      input: { command: "git status", description: "Check git baseline" },
    });
    apply("tool_call_result", {
      toolCallId: "bash-1",
      duration: 1,
      result: { success: true, content: "clean" },
    });
    // TodoWrite 结束后进入无显式进行中任务的后续时刻：终端与文档编辑均应折叠成同类分组。
    apply("tool_call_scheduled", {
      toolCallId: "todo-done",
      toolName: "TodoWrite",
      input: {
        todos: [
          {
            id: "t1",
            content: "Confirm baseline",
            activeForm: "Confirming baseline",
            status: "completed",
          },
        ],
      },
    });
    apply("tool_call_result", {
      toolCallId: "todo-done",
      duration: 1,
      result: { success: true, content: "OK" },
    });
    apply("tool_call_scheduled", {
      toolCallId: "bash-2",
      toolName: "Bash",
      input: { command: "node scripts/test.mjs", description: "Run release regression suite" },
    });
    apply("tool_call_result", {
      toolCallId: "bash-2",
      duration: 1,
      result: { success: true, content: "passed" },
    });
    apply("tool_call_scheduled", {
      toolCallId: "edit-1",
      toolName: "Edit",
      input: { file_path: "README.md" },
    });
    apply("tool_call_result", {
      toolCallId: "edit-1",
      duration: 1,
      result: { success: true, content: "OK" },
    });
    apply("model_streaming", {
      kind: "text_delta",
      delta: "Release workflow completed cleanly.",
      done: false,
      assistantMessageId: "msg-final",
    });
    apply("model_streaming", {
      kind: "text_end",
      delta: "",
      done: false,
      assistantMessageId: "msg-final",
    });
    apply("turn_complete", {
      response: "Release workflow completed cleanly.",
      tokenCount: 0,
      toolCallCount: 5,
      duration: 60_000,
      resultType: "success",
    });

    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.addInitScript((snapshot) => {
        window.__initialProjectedSnapshot = snapshot;
      }, projection.getSnapshot());
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
      );
      await page
        .getByText("Release workflow completed cleanly.", { exact: true })
        .waitFor({ timeout: 15000 });

      const history = page.locator("button[data-history-open]").first();
      await history.click();

      const firstMoment = page.getByRole("button", { name: "Confirm baseline", exact: true });
      const regressionMoment = page.getByRole("button", {
        name: "Run release regression suite",
        exact: true,
      });
      const docsMoment = page.getByRole("button", { name: "更新项目文档", exact: true });

      await firstMoment.waitFor({ timeout: 5000 });
      await regressionMoment.waitFor({ timeout: 5000 });
      await docsMoment.waitFor({ timeout: 5000 });

      assert.equal(await firstMoment.getAttribute("aria-expanded"), "false");
      assert.equal(await regressionMoment.getAttribute("aria-expanded"), "false");
      assert.equal(await docsMoment.getAttribute("aria-expanded"), "false");
      assert.equal(
        await page
          .getByText("Opening preamble before the first checklist.", { exact: true })
          .count(),
        0,
      );
      const historyContent = page
        .locator('[data-testid^="chat-assistant-history-content"]')
        .first();
      assert.equal(await historyContent.getByText(/README\.md/).count(), 0);

      // 展开首个时刻即可查看被吸收的开场旁白。
      await firstMoment.click();
      await page
        .getByText("Opening preamble before the first checklist.", { exact: true })
        .waitFor({ timeout: 5000 });
      await firstMoment.click();
      assert.equal(await firstMoment.getAttribute("aria-expanded"), "false");

      // 展开后续动作时刻即可查看对应文件编辑明细。
      await docsMoment.click();
      await historyContent
        .getByText(/README\.md/)
        .first()
        .waitFor({ timeout: 5000 });
      await docsMoment.click();
      assert.equal(await docsMoment.getAttribute("aria-expanded"), "false");
      await page.close();
    }
  },
);

test(
  "expanded running work places latest narration and live process below folded moments without duplication",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&reading-work&reading-live`,
      { waitUntil: "commit" },
    );

    const history = page.locator("button[data-history-open]").first();
    const workStatus = page.getByTestId("conversation-live-work-status");
    const baselineNote = page.getByText("Checking the baseline before the release.", {
      exact: true,
    });

    await workStatus
      .getByText(/node scripts\/verify-release\.mjs --tag/)
      .waitFor({ timeout: 60_000 });
    assert.equal(await baselineNote.count(), 0);
    assert.equal(await history.getAttribute("data-history-open"), "false");

    await history.click();
    const baselineButton = page.getByRole("button", {
      name: "Verify release baseline",
      exact: true,
    });
    const publishButton = page.getByRole("button", { name: "Verify published tag", exact: true });
    await baselineButton.waitFor();
    await publishButton.waitFor();
    await baselineNote.waitFor();
    assert.equal(await baselineNote.count(), 1);

    // 最新过程说明与实时进度行必须落在所有折叠时刻按钮的下方。
    const [publishBox, noteBox, statusBox] = await Promise.all([
      publishButton.boundingBox(),
      baselineNote.boundingBox(),
      workStatus.boundingBox(),
    ]);
    assert.ok(
      publishBox && noteBox && statusBox && publishBox.y < noteBox.y && noteBox.y < statusBox.y,
      JSON.stringify({ publishBox, noteBox, statusBox }),
    );

    // 展开所属时刻后，底部最新过程说明不重复出现，仍在原位展示。
    await baselineButton.click();
    assert.equal(await baselineNote.count(), 1);
    const [expandedNoteBox, expandedPublishBox] = await Promise.all([
      baselineNote.boundingBox(),
      publishButton.boundingBox(),
    ]);
    assert.ok(
      expandedNoteBox && expandedPublishBox && expandedNoteBox.y < expandedPublishBox.y,
      JSON.stringify({ expandedNoteBox, expandedPublishBox }),
    );

    // 展开当前运行中时刻后，底部 live preview 消失且命令原位可见。
    await publishButton.click();
    await page
      .getByText(/node scripts\/verify-release\.mjs --tag/)
      .filter({ visible: true })
      .waitFor();
    assert.equal(await workStatus.count(), 0);
    await page.close();
  },
);
