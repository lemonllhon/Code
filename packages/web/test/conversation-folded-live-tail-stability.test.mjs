import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "L09: folded live tail caps narration at 3 lines and holds monotonic high-water height without shifting messages above",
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
      await t.test(`${width}px 折叠运行态旁白 3 行封顶与单轮高水位防跳动`, async () => {
        const sessionId = "owner-recovery-session";
        const projection = new ProductProjection(sessionId, "observed");
        let seq = 0;
        const apply = (type, payload, turnId = "turn-1") => {
          const fromSeq = seq;
          const deltas = projection.applyEvent({
            id: `evt-${++seq}`,
            sessionId,
            turnId,
            traceId: "trace-l09",
            sequenceNumber: seq,
            timestamp: new Date(100_000 + seq * 1_000),
            type,
            payload,
          });
          return { fromSeq, toSeq: seq, deltas };
        };

        // 先填充多段超过一屏的历史轮次，确保时间线处于滚到底部贴底跟随态。
        apply(
          "turn_started",
          { turnNumber: 1, input: "Prepare release checklist", messageId: "u1" },
          "turn-1",
        );
        const filler = Array.from(
          { length: 14 },
          (_, index) =>
            `- Step ${index + 1}: Verified repository artifact integrity, release tag hashes, and remote mirror parity across targets.`,
        ).join("\n");
        apply(
          "model_streaming",
          { kind: "text_delta", delta: filler, done: false, assistantMessageId: "a1" },
          "turn-1",
        );
        apply(
          "model_streaming",
          { kind: "text_end", delta: "", done: false, assistantMessageId: "a1" },
          "turn-1",
        );
        apply("turn_complete", { resultType: "success", duration: 12_000 }, "turn-1");

        // 第 2 轮进入折叠运行态：先有工具 + 超 3 行（6 行）长过程旁白 + 带末行输出的运行中 Bash。
        apply(
          "turn_started",
          { turnNumber: 2, input: "Verify v5.7.4 tags and push remotes", messageId: "u2" },
          "turn-2",
        );
        apply(
          "tool_call_scheduled",
          {
            toolCallId: "bash-1",
            toolName: "Bash",
            input: { command: "git tag -v v5.7.4", description: "Verify tag" },
          },
          "turn-2",
        );
        apply(
          "tool_call_result",
          { toolCallId: "bash-1", duration: 1, result: { success: true, content: "ok" } },
          "turn-2",
        );
        const longNarration = [
          "Line 1: tag tree verified across worker 39a67308, notices ae3ac78e, and inventory 4fd31987 with full parity.",
          "Line 2: verify:release-state checks completed with zero drift across desktop and remote build manifests.",
          "Line 3: comparing cross-tag notice checksums and confirming cua-broker.d.ts.map remains excluded from release.",
          "Line 4: checking SSH remote branch alignment before tagging and pushing the verified release commit.",
          "Line 5: preparing mirror sync targets for both primary repository and secondary worker deployment remote.",
          "Line 6: final pre-push verification complete, proceeding with tag push command now.",
        ].join("\n\n");
        apply(
          "model_streaming",
          { kind: "text_delta", delta: longNarration, done: false, assistantMessageId: "a2-1" },
          "turn-2",
        );
        apply(
          "model_streaming",
          { kind: "text_end", delta: "", done: false, assistantMessageId: "a2-1" },
          "turn-2",
        );
        apply(
          "tool_call_scheduled",
          {
            toolCallId: "bash-2",
            toolName: "Bash",
            input: { command: "git ls-remote origin", description: "Check remote tags" },
          },
          "turn-2",
        );
        apply("tool_call_started", { toolCallId: "bash-2", toolName: "Bash" }, "turn-2");

        const page = await browser.newPage({ viewport: { width, height: 760 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.addInitScript((snapshot) => {
            window.__initialProjectedSnapshot = snapshot;
          }, projection.getSnapshot());
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
            { waitUntil: "commit" },
          );

          const deliver = async (step) => {
            if (!step.deltas.length) return;
            await page.evaluate(
              ({ fromSeq, toSeq, deltas }) =>
                window.__deliverProjectedDeltas(fromSeq, toSeq, deltas),
              step,
            );
          };

          const narrationBox = page.getByTestId("conversation-folded-live-narration");
          const liveTail = page.getByTestId("conversation-folded-live-tail");
          const userBubble = page.getByText("Verify v5.7.4 tags and push remotes", { exact: true });
          const workHeader = page.locator("button[data-history-open]").last();
          await narrationBox.waitFor({ timeout: 20_000 });
          await page.getByTestId("conversation-live-work-status").waitFor();

          const readGeometry = () =>
            page.evaluate(() => {
              const tail = document.querySelector('[data-testid="conversation-folded-live-tail"]');
              const narration = document.querySelector(
                '[data-testid="conversation-folded-live-narration"]',
              );
              const track = document.querySelector(
                '[data-testid="conversation-folded-live-narration-track"]',
              );
              const transform = track ? getComputedStyle(track).transform : "none";
              const translateY =
                transform && transform !== "none" ? new DOMMatrix(transform).m42 : 0;
              const headers = document.querySelectorAll("button[data-history-open]");
              const header = headers[headers.length - 1];
              const user = [...document.querySelectorAll("*")].find(
                (el) =>
                  el.childNodes.length === 1 &&
                  el.textContent === "Verify v5.7.4 tags and push remotes",
              );
              return {
                tailHeight: tail?.getBoundingClientRect().height ?? 0,
                tailActive: tail?.getAttribute("data-high-water-active") ?? null,
                narrationHeight: narration?.getBoundingClientRect().height ?? 0,
                narrationOverflowY: narration ? getComputedStyle(narration).overflowY : null,
                narrationOverflowAttr: narration?.getAttribute("data-narration-overflow") ?? null,
                narrationRollPhase: narration?.getAttribute("data-narration-roll-phase") ?? null,
                narrationScrollMask: narration?.getAttribute("data-narration-scroll-mask") ?? null,
                narrationClientHeight: narration?.clientHeight ?? 0,
                narrationTrackHeight: track?.scrollHeight ?? 0,
                translateY,
                headerY: header?.getBoundingClientRect().y ?? 0,
                userY: user?.getBoundingClientRect().y ?? 0,
              };
            });

          // 等待贴底稳定与首帧高水位落定
          await page.waitForTimeout(120);
          const peak = await readGeometry();
          assert.equal(peak.tailActive, "true", JSON.stringify(peak));
          // 6 行长旁白必须封顶在 3 行上限内且为 overflow-hidden（无内嵌滚动条），单份 DOM 节点不重复
          assert.equal(peak.narrationOverflowY, "hidden", JSON.stringify(peak));
          assert.equal(peak.narrationOverflowAttr, "true", JSON.stringify(peak));
          assert.equal(await page.getByText(/Line 1: tag tree verified/).count(), 1);
          assert.ok(
            peak.narrationHeight > 40 && peak.narrationHeight <= 105,
            `expected 3-line capped narration height, got ${JSON.stringify(peak)}`,
          );
          assert.ok(
            peak.narrationTrackHeight > peak.narrationClientHeight + 10,
            `expected overflowing track for 6-line narration, got ${JSON.stringify(peak)}`,
          );

          // L11：超出 3 行后自动纵向滚屏显示（translateY 自动变为负值，触发渐隐遮罩，上方消息纹丝不动）
          await page.waitForFunction(
            () => {
              const track = document.querySelector(
                '[data-testid="conversation-folded-live-narration-track"]',
              );
              if (!track) return false;
              const transform = getComputedStyle(track).transform;
              return transform !== "none" && new DOMMatrix(transform).m42 < -8;
            },
            { timeout: 6_000 },
          );
          const rolling = await readGeometry();
          assert.ok(rolling.translateY < -8, JSON.stringify(rolling));
          assert.ok(
            rolling.narrationScrollMask === "both" || rolling.narrationScrollMask === "top",
            JSON.stringify(rolling),
          );
          assert.ok(
            Math.abs(rolling.headerY - peak.headerY) <= 1,
            JSON.stringify({ peak, rolling }),
          );
          assert.ok(Math.abs(rolling.userY - peak.userY) <= 1, JSON.stringify({ peak, rolling }));

          // 桌面端悬停暂停滚屏；移出鼠标后继续；reduced-motion 立即停在顶部不滚屏
          if (width === 1280) {
            await narrationBox.hover();
            await page.waitForTimeout(60);
            const hoverStart = (await readGeometry()).translateY;
            await page.waitForTimeout(260);
            const hoverAfter = (await readGeometry()).translateY;
            assert.ok(
              Math.abs(hoverAfter - hoverStart) <= 1,
              `hover should pause rolling: ${JSON.stringify({ hoverStart, hoverAfter })}`,
            );
            await page.mouse.move(4, 4);
            await page.emulateMedia({ reducedMotion: "reduce" });
            await page.waitForTimeout(80);
            assert.equal((await readGeometry()).translateY, 0);
            await page.emulateMedia({ reducedMotion: "no-preference" });
          }

          // 阶段 2：Bash 完成进入 waitingForModel（bashTailLine 消失，-20px）+ 新 1 行短旁白流式替换
          // （期间 liveRow/liveActivity 暂隐 -44px，旁白从 3 行缩为 1 行 -52px）
          await deliver(
            apply(
              "tool_call_result",
              { toolCallId: "bash-2", duration: 1, result: { success: true, content: "ok" } },
              "turn-2",
            ),
          );
          await deliver(
            apply(
              "model_network_status",
              {
                type: "model_request_started",
                attempt: 1,
                requestId: "req-next",
                querySource: "main_turn",
              },
              "turn-2",
            ),
          );
          await deliver(
            apply(
              "model_streaming",
              {
                kind: "text_delta",
                delta: "Short 1-line update: pushing tag now.",
                done: false,
                assistantMessageId: "a2-2",
              },
              "turn-2",
            ),
          );
          await page.getByText("Short 1-line update: pushing tag now.", { exact: true }).waitFor();
          await page.waitForTimeout(80);
          const duringShortStreaming = await readGeometry();
          assert.ok(
            duringShortStreaming.tailHeight >= peak.tailHeight - 1,
            `high-water tail must not shrink on 3->1 line swap: ${JSON.stringify({ peak, duringShortStreaming })}`,
          );
          assert.ok(
            Math.abs(duringShortStreaming.headerY - peak.headerY) <= 1,
            `work header shifted vertically: ${JSON.stringify({ peak, duringShortStreaming })}`,
          );
          assert.ok(
            Math.abs(duringShortStreaming.userY - peak.userY) <= 1,
            `user message shifted vertically: ${JSON.stringify({ peak, duringShortStreaming })}`,
          );

          // 阶段 3：短旁白结束再次等待模型响应 -> 仍维持同一高水位，上方零位移
          await deliver(
            apply(
              "model_streaming",
              { kind: "text_end", delta: "", done: false, assistantMessageId: "a2-2" },
              "turn-2",
            ),
          );
          await deliver(
            apply(
              "model_network_status",
              {
                type: "model_request_started",
                attempt: 1,
                requestId: "req-wait",
                querySource: "main_turn",
              },
              "turn-2",
            ),
          );
          await page.getByTestId("conversation-live-activity-status").waitFor();
          await page.waitForTimeout(80);
          const duringWaitAfterShort = await readGeometry();
          assert.ok(
            duringWaitAfterShort.tailHeight >= peak.tailHeight - 1,
            JSON.stringify({ peak, duringWaitAfterShort }),
          );
          assert.ok(
            Math.abs(duringWaitAfterShort.headerY - peak.headerY) <= 1,
            JSON.stringify({ peak, duringWaitAfterShort }),
          );
          assert.ok(
            Math.abs(duringWaitAfterShort.userY - peak.userY) <= 1,
            JSON.stringify({ peak, duringWaitAfterShort }),
          );

          // 阶段 4：展开工作头立即释放高水位锁；收起后再完结整轮，尾部彻底释放零残留空白
          await workHeader.click();
          await page.waitForFunction(
            () =>
              !document.querySelector(
                '[data-testid="conversation-folded-live-tail"][data-high-water-active="true"]',
              ),
          );
          await workHeader.click();
          await deliver(
            apply(
              "model_streaming",
              {
                kind: "text_delta",
                delta: "All release tags pushed.",
                done: false,
                assistantMessageId: "a2-final",
              },
              "turn-2",
            ),
          );
          await deliver(
            apply(
              "model_streaming",
              { kind: "text_end", delta: "", done: false, assistantMessageId: "a2-final" },
              "turn-2",
            ),
          );
          await deliver(
            apply("turn_complete", { resultType: "success", duration: 30_000 }, "turn-2"),
          );
          await page.getByText("All release tags pushed.", { exact: true }).waitFor();
          assert.equal(await liveTail.count(), 0);
          assert.ok(await userBubble.isVisible());
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }
  },
);
