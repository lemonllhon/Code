import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "L12: folded narration renders full uncapped content without 3-line rolling viewport or high-water height lock",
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
      await t.test(`${width}px 折叠运行态过程旁白不设行数上限且自然高度回收`, async () => {
        const sessionId = "owner-recovery-session";
        const projection = new ProductProjection(sessionId, "observed");
        let seq = 0;
        const apply = (type, payload, turnId = "turn-1") => {
          const fromSeq = seq;
          const deltas = projection.applyEvent({
            id: `evt-${++seq}`,
            sessionId,
            turnId,
            traceId: "trace-l12",
            sequenceNumber: seq,
            timestamp: new Date(100_000 + seq * 1_000),
            type,
            payload,
          });
          return { fromSeq, toSeq: seq, deltas };
        };

        // 先填充历史轮次，确保时间线处于常规可滚状态。
        apply(
          "turn_started",
          { turnNumber: 1, input: "Prepare release checklist", messageId: "u1" },
          "turn-1",
        );
        const filler = Array.from(
          { length: 8 },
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

        // 第 2 轮进入折叠运行态：工具 + 6 段超长过程旁白 + 运行中 Bash。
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

          const narrationBox = page.locator('[data-assistant-text-variant="narration"]').last();
          const workHeader = page.locator("button[data-history-open]").last();
          await narrationBox.waitFor({ timeout: 20_000 });
          await page.getByTestId("conversation-live-work-status").waitFor();

          const readGeometry = () =>
            page.evaluate(() => {
              const narrations = document.querySelectorAll(
                '[data-assistant-text-variant="narration"]',
              );
              const narration = narrations[narrations.length - 1] ?? null;
              const segment = narration?.closest(".history-message") ?? null;
              const narrationStyle = narration ? getComputedStyle(narration) : null;
              const parentStyle = narration?.parentElement
                ? getComputedStyle(narration.parentElement)
                : null;
              const segmentStyle = segment ? getComputedStyle(segment) : null;
              return {
                hasLegacyLiveTail:
                  document.querySelector('[data-testid="conversation-folded-live-tail"]') !== null,
                hasLegacyNarrationViewport:
                  document.querySelector('[data-testid="conversation-folded-live-narration"]') !==
                  null,
                hasLegacyNarrationTrack:
                  document.querySelector(
                    '[data-testid="conversation-folded-live-narration-track"]',
                  ) !== null,
                narrationHeight: narration?.getBoundingClientRect().height ?? 0,
                narrationScrollHeight: narration?.scrollHeight ?? 0,
                narrationClientHeight: narration?.clientHeight ?? 0,
                narrationMaxHeight: narrationStyle?.maxHeight ?? null,
                narrationOverflowY: narrationStyle?.overflowY ?? null,
                parentMaxHeight: parentStyle?.maxHeight ?? null,
                parentOverflowY: parentStyle?.overflowY ?? null,
                segmentHeight: segment?.getBoundingClientRect().height ?? 0,
                segmentMinHeight: segmentStyle?.minHeight ?? null,
              };
            });

          await page.waitForTimeout(120);
          const longGeometry = await readGeometry();

          // 1. 不存在高水位锁与 3 行滚屏包装；6 段长旁白完整展示，无 max-height / overflow-hidden 裁切
          assert.equal(longGeometry.hasLegacyLiveTail, false, JSON.stringify(longGeometry));
          assert.equal(
            longGeometry.hasLegacyNarrationViewport,
            false,
            JSON.stringify(longGeometry),
          );
          assert.equal(longGeometry.hasLegacyNarrationTrack, false, JSON.stringify(longGeometry));
          assert.equal(longGeometry.narrationMaxHeight, "none", JSON.stringify(longGeometry));
          assert.equal(longGeometry.parentMaxHeight, "none", JSON.stringify(longGeometry));
          assert.notEqual(longGeometry.narrationOverflowY, "hidden", JSON.stringify(longGeometry));
          assert.notEqual(longGeometry.parentOverflowY, "hidden", JSON.stringify(longGeometry));
          assert.ok(
            longGeometry.narrationHeight > 140,
            `expected uncapped 6-paragraph narration height > 140px, got ${JSON.stringify(longGeometry)}`,
          );
          assert.ok(
            Math.abs(longGeometry.narrationScrollHeight - longGeometry.narrationClientHeight) <= 2,
            `expected no vertical clipping on narration: ${JSON.stringify(longGeometry)}`,
          );
          assert.equal(await page.getByText(/Line 1: tag tree verified/).count(), 1);
          assert.equal(await page.getByText(/Line 6: final pre-push verification/).count(), 1);
          assert.ok(await page.getByText(/Line 6: final pre-push verification/).isVisible());

          // 2. 长旁白替换为 1 行短旁白后，工作段高度随之自然回落（不再被单轮高水位锁撑住）
          await deliver(
            apply(
              "tool_call_result",
              { toolCallId: "bash-2", duration: 1, result: { success: true, content: "ok" } },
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
          const shortGeometry = await readGeometry();
          assert.ok(
            shortGeometry.narrationHeight < longGeometry.narrationHeight - 80,
            `expected narration height to shrink naturally: ${JSON.stringify({ longGeometry, shortGeometry })}`,
          );
          assert.ok(
            shortGeometry.segmentHeight < longGeometry.segmentHeight - 80,
            `expected work segment height to shrink without high-water floor: ${JSON.stringify({ longGeometry, shortGeometry })}`,
          );

          // 3. 展开工作头与阶段明细、收起并完结整轮，渲染正常且控制台零报错
          await workHeader.click();
          await page.waitForFunction(() => {
            const headers = document.querySelectorAll("button[data-history-open]");
            return headers[headers.length - 1]?.getAttribute("data-history-open") === "true";
          });
          const collapsedPhases = page.locator('[data-work-phase-open="false"] > button');
          while ((await collapsedPhases.count()) > 0) {
            await collapsedPhases.first().click();
          }
          await page.getByText(/Line 1: tag tree verified/).waitFor();
          await workHeader.click();
          await deliver(
            apply(
              "model_streaming",
              { kind: "text_end", delta: "", done: false, assistantMessageId: "a2-2" },
              "turn-2",
            ),
          );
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
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }
  },
);
