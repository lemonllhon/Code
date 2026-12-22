import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

// 从真实运行轮次生成初始窗口。等待计数使用协议快照和 state.updated 两种交付方式，
// 无需启动模型、执行真实命令或等待时钟越过阈值。
function waitingSession(ProductProjection) {
  const sessionId = "owner-recovery-session";
  const projection = new ProductProjection(sessionId, "observed");
  projection.seedUsage({
    contextWindow: { usedTokens: 183_800, maxTokens: 960_000, autoCompactThresholdTokens: 192_000 },
  });
  let seq = 0;
  const startedAt = Date.now() - 15_000;
  const apply = (type, payload) =>
    projection.applyEvent({
      id: "wait-" + ++seq,
      sessionId,
      turnId: "turn-1",
      traceId: "wait-trace",
      sequenceNumber: seq,
      timestamp: new Date(startedAt + seq * 100),
      type,
      payload,
    });
  apply("turn_started", { turnNumber: 1, input: "Check changes", messageId: "u1" });
  for (const toolCallId of ["read1", "read2"]) {
    apply("tool_call_scheduled", { toolCallId, toolName: "Read", input: { file_path: "file.ts" } });
    apply("tool_call_result", {
      toolCallId,
      duration: 40,
      result: { success: true, content: "ok" },
    });
  }
  apply("model_network_status", {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-1",
    querySource: "main_turn",
  });
  const snapshot = structuredClone(projection.getSnapshot());
  assert.equal(snapshot.control.activity?.phase, "waitingForModel");
  const ready = [
    ...apply("model_wait_prepared", {
      requestId: "req-1",
      work: {
        changedFiles: 3,
        additions: 21,
        deletions: 4,
        outlines: 2,
        comparedEdits: 3,
        newDiagnostics: 1,
        memoryMatches: 2,
        historyMatches: 1,
      },
    }),
    ...apply("model_streaming", {
      kind: "text_start",
      delta: "",
      done: false,
      assistantMessageId: "answer",
    }),
  ];
  const resumed = projection.getSnapshot();
  assert.equal(resumed.control.activity.waitStage, "streaming");
  assert.equal(resumed.control.activity.waitWork.changedFiles, 3);
  return { snapshot, resumed, ready, apply };
}

test(
  "#21: real model wait details fit the live bar and disappear with it",
  { timeout: 100_000 },
  async (t) => {
    const { ProductProjection } = await tsImport(
      new URL(
        "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection.ts",
        import.meta.url,
      ).href,
      import.meta.url,
    );
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390, 320]) {
      await t.test(
        width + "px wait details, background deduplication and keyboard navigation",
        async () => {
          const english = width === 320;
          const page = await browser.newPage({
            viewport: { width, height: 710 },
            hasTouch: width < 500,
          });
          const errors = [];
          page.on("pageerror", (error) => errors.push(error.message));
          try {
            const { snapshot, resumed, ready, apply } = waitingSession(ProductProjection);
            let seq = resumed.seq;
            const update = async (deltas, fromSeq = seq - 1) => {
              await page.evaluate(
                ({ fromSeq, seq, deltas }) => window.__deliverProjectedDeltas(fromSeq, seq, deltas),
                { fromSeq, seq, deltas },
              );
            };
            const work = {
              title: "private-command",
              status: "running",
              startedAt: snapshot.control.activity.startedAt,
              anchorRowId: null,
            };
            const facts = {
              backgroundWorks: [
                { ...work, kind: "bash", workId: "terminal" },
                { ...work, kind: "bash", workId: "settled", status: "resultPending" },
                { ...work, kind: "subagent", workId: "sub", childSessionId: "child" },
                { ...work, kind: "workflow", workId: "workflow" },
              ],
              subagents: {
                revision: 1,
                childSessionIds: ["child"],
                endedTotal: 0,
                running: [{ ...work, childSessionId: "child", subagentType: "dev" }],
              },
            };
            const live = width !== 390;
            await page.addInitScript(
              (value) => {
                window.__initialProjectedSnapshot = value;
              },
              live ? snapshot : { ...resumed, ...facts },
            );
            await page.goto(
              "http://127.0.0.1:" +
                port +
                "/test/fixtures/conversation-send.html?owner-recovery" +
                (english ? "&english" : ""),
              { waitUntil: "commit" },
            );
            const status = page.getByTestId("conversation-live-activity-status");
            const trigger = status.getByTestId("conversation-wait-details");
            const details = page.getByTestId("conversation-wait-popover");
            await status.waitFor();
            const height = await status.evaluate((el) => el.getBoundingClientRect().height);
            if (live) {
              assert.equal(await trigger.count(), 0);
              await update([...ready, { op: "state.updated", patch: facts }], snapshot.seq);
            }
            await trigger.waitFor({ timeout: 5_000 });
            const duration = await page
              .getByTestId("conversation-work-card-duration")
              .last()
              .boundingBox();
            const picker = await page
              .getByTestId("conversation-moment-picker")
              .last()
              .boundingBox();
            assert.ok(
              duration && picker && duration.x + duration.width <= picker.x,
              "elapsed badge must not overlap the moment picker",
            );
            assert.equal(await status.evaluate((el) => el.getBoundingClientRect().height), height);
            assert.match(await trigger.textContent(), /184k tokens/);
            assert.match(await trigger.textContent(), english ? /Waiting \d+s/ : /等待 \d+ 秒/);
            await trigger.focus();
            await page.keyboard.press("Enter");
            await details.waitFor();
            const text = (await details.innerText()).replace(/\s+/gu, " ");
            assert.match(text, english ? /Session background tasks 3/ : /会话后台任务 3/);
            for (const fact of english
              ? [
                  "Files changed 3",
                  "+21 −4",
                  "Outlines ready 2",
                  "New diagnostics 1",
                  "Memory matches 2",
                  "History matches 1",
                  "Terminals 1",
                  "Agents 1",
                  "Workflows 1",
                  "Stream event received",
                ]
              : [
                  "变更文件 3",
                  "+21 −4",
                  "大纲就绪 2",
                  "新增诊断 1",
                  "记忆命中 2",
                  "历史命中 1",
                  "终端 1",
                  "智能体 1",
                  "工作流 1",
                  "已收到响应流事件",
                ]) {
              assert.ok(text.includes(fact), text);
            }
            assert.doesNotMatch(text, /private-command|chat\.activity\./);
            assert.ok(
              await details.evaluate((el) => {
                const rect = el.getBoundingClientRect();
                return (
                  rect.left >= 0 &&
                  rect.right <= window.innerWidth &&
                  el.scrollWidth <= el.clientWidth
                );
              }),
            );
            await page.keyboard.press("Escape");
            await details.waitFor({ state: "detached" });
            assert.ok(await trigger.evaluate((el) => el === document.activeElement));

            const header = page
              .getByTestId("conversation-work-card")
              .last()
              .locator("button[data-history-open]");
            await header.click();
            await trigger.waitFor();
            assert.equal(await header.getAttribute("data-history-open"), "true");
            if (english) await trigger.tap();
            else await trigger.click();
            await details.waitFor();
            seq++;
            await update([
              ...apply("model_network_status", {
                type: "model_stream_stalled",
                requestId: "req-1",
                querySource: "main_turn",
                attempt: 1,
              }),
              {
                op: "state.updated",
                patch: {
                  backgroundWorks: [],
                  subagents: { ...facts.subagents, running: [], revision: 2 },
                },
              },
            ]);
            await details
              .getByText(english ? "Response stream stalled" : "响应流停滞", { exact: true })
              .waitFor();
            assert.doesNotMatch(await details.innerText(), /Agents 1|智能体 1|终端 1|Workflows 1/);
            seq++;
            await update(
              apply("model_streaming", {
                kind: "text_delta",
                delta: "ready",
                done: false,
                assistantMessageId: "answer",
              }),
            );
            await status.waitFor({ state: "detached" });
            await details.waitFor({ state: "detached" });
            assert.deepEqual(errors, []);
          } finally {
            await page.close();
          }
        },
      );
    }
  },
);
