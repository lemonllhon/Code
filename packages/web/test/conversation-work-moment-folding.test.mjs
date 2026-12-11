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

test(
  "parallel Agent failures show the same safe reason in live and recovered conversations",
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
        const apply = (type, payload) => {
          const fromSeq = events.length;
          const event = {
            eventId: `evt-${fromSeq + 1}`,
            sequenceNumber: fromSeq + 1,
            timestamp: new Date(100_000 + fromSeq * 1000),
            sessionId,
            turnId: "turn-1",
            type,
            payload,
          };
          events.push(event);
          return { fromSeq, toSeq: events.length, deltas: projection.applyEvent(event) };
        };
        apply("turn_started", { turnNumber: 1, input: "Inspect both modules", messageId: "u1" });
        for (const id of ["protocol", "renderer"]) {
          const description = `Inspect ${id}`;
          apply("tool_call_scheduled", {
            toolName: "Agent",
            toolCallId: id,
            input: { description, subagent_type: "Explore" },
          });
          apply("subagent_spawned", {
            agentId: id,
            agentType: "Explore",
            parentToolCallId: id,
            childSessionId: `child-${id}`,
            description,
            waveId: "parallel",
          });
        }
        const open = async (snapshot) => {
          const page = await browser.newPage({ viewport: { width, height: 800 } });
          await page.addInitScript((initial) => {
            window.__initialProjectedSnapshot = initial;
          }, snapshot);
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
          );
          const work = page.getByTestId("conversation-work-card");
          const toggle = work.locator("button[data-history-open]");
          await toggle.waitFor();
          if ((await toggle.getAttribute("data-history-open")) === "false") await toggle.click();
          for (const button of await work.locator('[data-work-phase-open="false"] > button').all())
            await button.click();
          await page.getByTestId("agent-wave-pills-parallel").waitFor();
          return page;
        };
        const check = async (page) => {
          const pills = page.getByTestId("agent-wave-pills-parallel");
          await pills
            .locator('[data-agent-status="failed"]')
            .getByText("模型连接中断", { exact: true })
            .waitFor();
          assert.doesNotMatch(
            await pills.evaluate((el) => el.outerHTML),
            /private-trace|Upstream HTTP|upstream_http2_stream_error/,
          );
          assert.match(
            await pills.locator('[data-agent-status="done"]').innerText(),
            /Inspect protocol/,
          );
          await page.getByTestId("agent-wave-toggle-parallel").click();
          const details = page.getByTestId("agent-wave-details-parallel");
          const reason = details.getByText("模型连接中断", { exact: true });
          await reason.hover();
          assert.doesNotMatch(
            (await page.getByRole("tooltip").allTextContents()).join("\n"),
            /private-trace|Upstream HTTP|upstream_http2_stream_error/,
          );
          assert.doesNotMatch(
            await details.evaluate((el) => el.outerHTML),
            /private-trace|Upstream HTTP|upstream_http2_stream_error/,
          );
          assert.deepEqual(
            await page.evaluate(() => window.__ownerRecovery.commands.map((cmd) => cmd.type)),
            [],
          );
        };
        const page = await open(projection.getSnapshot());
        if (width === 390) await page.close(); // 手机在终态前断开，回来时读取新的投影快照。
        const raw = JSON.stringify({
          code: "upstream_http2_stream_error",
          message: "Upstream HTTP/2 stream failed; traceId=private-trace",
        });
        for (const id of ["protocol", "renderer"]) {
          const ok = id === "protocol";
          const steps = [
            apply("subagent_stopped", {
              agentId: id,
              parentToolCallId: id,
              agentType: "Explore",
              status: ok ? "completed" : "failed",
              summaryText: ok ? "Done" : "network_error",
            }),
            apply("tool_call_result", {
              toolCallId: id,
              duration: 1,
              result: {
                success: ok,
                content: ok ? "Done" : raw,
                ...(ok ? {} : { error: { type: "tool_execution_failed", message: raw } }),
              },
            }),
          ];
          if (width === 1280)
            for (const step of steps)
              await page.evaluate(
                ({ fromSeq, toSeq, deltas }) =>
                  window.__deliverProjectedDeltas(fromSeq, toSeq, deltas),
                step,
              );
        }
        if (width === 1280) {
          await check(page);
          await page.close();
        }
        const cold = new ProductProjection(sessionId, "observed");
        cold.beginHydrationReplay();
        for (const event of events) cold.applyHydrationEvent(event);
        cold.completeHydrationReplay();
        const restored = await open(cold.getSnapshot());
        try {
          await check(restored);
        } finally {
          await restored.close();
        }
      });
    }
  },
);
