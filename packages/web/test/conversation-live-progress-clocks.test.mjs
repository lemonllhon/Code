import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "L10: folded live tool shimmer, outputPreview Bash tail, >=5s elapsed timers, and visible-blurred 1Hz clocks stay alive",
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
      await t.test(
        `${width}px 折叠态实时尾行/单工具耗时/等待读秒与失焦可见时钟不冻结`,
        async () => {
          const sessionId = "owner-recovery-session";
          const projection = new ProductProjection(sessionId, "observed");
          let seq = 0;
          // 使用真实当前时钟往前偏移 12s，保证运行时长与等待读秒落在实际可读秒区间内。
          const baseNow = Date.now() - 12_000;
          const apply = (type, payload, turnId = "turn-1", ts = baseNow + seq * 500) => {
            const fromSeq = seq;
            const deltas = projection.applyEvent({
              id: `evt-l10-${++seq}`,
              sessionId,
              turnId,
              traceId: "trace-l10",
              sequenceNumber: seq,
              timestamp: new Date(ts),
              type,
              payload,
            });
            return { fromSeq, toSeq: seq, deltas };
          };

          // 填充一轮历史后进入第 2 轮折叠运行态（2 个工具触发默认折叠）
          apply(
            "turn_started",
            { turnNumber: 1, input: "Run workspace diagnostics", messageId: "u1" },
            "turn-1",
            baseNow - 20_000,
          );
          apply(
            "model_streaming",
            {
              kind: "text_delta",
              delta: "Diagnostics ready.",
              done: false,
              assistantMessageId: "a1",
            },
            "turn-1",
            baseNow - 18_000,
          );
          apply(
            "model_streaming",
            { kind: "text_end", delta: "", done: false, assistantMessageId: "a1" },
            "turn-1",
            baseNow - 17_000,
          );
          apply(
            "turn_complete",
            { resultType: "success", duration: 3_000 },
            "turn-1",
            baseNow - 16_000,
          );

          apply(
            "turn_started",
            { turnNumber: 2, input: "Typecheck and verify live status", messageId: "u2" },
            "turn-2",
            baseNow,
          );
          apply(
            "tool_call_scheduled",
            {
              toolCallId: "read-1",
              toolName: "Read",
              input: {
                file_path:
                  "packages/ui/src/features/conversation/timeline/ConversationLiveProcessRow.tsx",
              },
            },
            "turn-2",
            baseNow + 500,
          );
          apply(
            "tool_call_result",
            { toolCallId: "read-1", duration: 100, result: { success: true, content: "ok" } },
            "turn-2",
            baseNow + 1_000,
          );
          // 第 2 个工具：运行超过 8 秒的 Bash 命令，最初无输出
          apply(
            "tool_call_scheduled",
            {
              toolCallId: "bash-long",
              toolName: "Bash",
              input: { command: "pnpm typecheck", description: "Run typecheck" },
            },
            "turn-2",
            baseNow + 1_500,
          );
          apply(
            "tool_call_started",
            { toolCallId: "bash-long", toolName: "Bash" },
            "turn-2",
            baseNow + 2_000,
          );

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

            const liveRow = page.getByTestId("conversation-live-work-status");
            await liveRow.waitFor({ timeout: 20_000 });

            // 1. 运行中 Bash 折叠行必须透传 isRunning（存在 animated-gradient-text）并展示 >=5s 单工具耗时
            await page.getByTestId("conversation-live-tool-elapsed").waitFor({ timeout: 10_000 });
            const hasShimmer = await liveRow.locator(".animated-gradient-text").count();
            assert.ok(hasShimmer >= 1, "expected animated-gradient-text on running folded tool");

            // 2. 经真实 v4 tool_call_progress 推送 outputPreview，折叠行必须渲染剥离 ANSI 后的最后一行
            await deliver(
              apply(
                "tool_call_progress",
                {
                  toolCallId: "bash-long",
                  toolName: "Bash",
                  elapsedMs: 9_000,
                  outputBytes: 120,
                  stdoutBytes: 120,
                  stderrBytes: 0,
                  outputPreview: {
                    text: "\u001b[32m@lcode/ui:typecheck\u001b[0m\nChecking packages/ui/src/features/conversation/timeline/ConversationLiveProcessRow.tsx\n",
                    fullText:
                      "@lcode/ui:typecheck\nChecking packages/ui/src/features/conversation/timeline/ConversationLiveProcessRow.tsx\n",
                    totalLines: 2,
                    totalBytes: 120,
                    linesEstimated: false,
                  },
                },
                "turn-2",
                Date.now(),
              ),
            );
            const bashTail = page.getByTestId("conversation-live-bash-tail");
            await bashTail.waitFor({ timeout: 10_000 });
            assert.equal(
              (await bashTail.textContent())?.trim(),
              "Checking packages/ui/src/features/conversation/timeline/ConversationLiveProcessRow.tsx",
            );

            // 3. 失焦但页面仍可见（document.hidden === false）时，运行中轮次与单工具 1Hz 计时器及执行卡片进度动画必须继续运行而非冻结
            await page.evaluate(() => {
              document.documentElement.dataset.lcodeVisibility = "visible";
              document.documentElement.dataset.lcodeWindowFocus = "blurred";
              window.dispatchEvent(new Event("blur"));
            });
            const blurredCardAnim = await page.evaluate(() => {
              const cards = document.querySelectorAll('[data-testid="conversation-work-card"]');
              const card = cards[cards.length - 1] ?? null;
              const headerSpinner = card?.querySelector(
                "[data-conversation-history-header] .animate-spin",
              );
              const liveShimmer = card?.querySelector(".animated-gradient-text");
              return {
                liveExecutionAttr: card?.getAttribute("data-lcode-live-execution") ?? null,
                headerSpinnerPlayState: headerSpinner
                  ? getComputedStyle(headerSpinner).animationPlayState
                  : null,
                liveShimmerPlayState: liveShimmer
                  ? getComputedStyle(liveShimmer).animationPlayState
                  : null,
              };
            });
            assert.equal(blurredCardAnim.liveExecutionAttr, "true");
            assert.equal(blurredCardAnim.headerSpinnerPlayState, "running");
            assert.equal(blurredCardAnim.liveShimmerPlayState, "running");
            const beforeBlurTick = await page.evaluate(() => ({
              now: Date.now(),
              hidden: document.hidden,
              count: document.querySelectorAll('[data-testid="conversation-live-tool-elapsed"]')
                .length,
              toolElapsed:
                document
                  .querySelector('[data-testid="conversation-live-tool-elapsed"]')
                  ?.textContent?.trim() ?? "",
              headerText:
                [...document.querySelectorAll("button[data-history-open]")]
                  .at(-1)
                  ?.textContent?.trim() ?? "",
            }));
            assert.equal(beforeBlurTick.hidden, false);
            await page.waitForTimeout(2_300);
            const afterBlurTick = await page.evaluate(() => ({
              now: Date.now(),
              toolElapsed:
                document
                  .querySelector('[data-testid="conversation-live-tool-elapsed"]')
                  ?.textContent?.trim() ?? "",
              headerText:
                [...document.querySelectorAll("button[data-history-open]")]
                  .at(-1)
                  ?.textContent?.trim() ?? "",
            }));
            assert.notEqual(
              afterBlurTick.toolElapsed,
              beforeBlurTick.toolElapsed,
              `expected running tool elapsed to keep ticking while visible-blurred: ${JSON.stringify({ beforeBlurTick, afterBlurTick })}`,
            );
            assert.notEqual(
              afterBlurTick.headerText,
              beforeBlurTick.headerText,
              `expected work duration header to keep ticking while visible-blurred: ${JSON.stringify({ beforeBlurTick, afterBlurTick })}`,
            );

            // 4. Bash 结束进入 waitingForModel（已等待 > 5s）：展示等待读秒且在失焦可见态继续推进
            await deliver(
              apply(
                "tool_call_result",
                {
                  toolCallId: "bash-long",
                  duration: 10_000,
                  result: { success: true, content: "ok" },
                },
                "turn-2",
                Date.now(),
              ),
            );
            await deliver(
              apply(
                "model_network_status",
                {
                  type: "model_request_started",
                  attempt: 1,
                  requestId: "req-l10-wait",
                  querySource: "main_turn",
                },
                "turn-2",
                Date.now() - 7_000,
              ),
            );
            const activityRow = page.getByTestId("conversation-live-activity-status");
            await activityRow.waitFor({ timeout: 10_000 });
            const activitySpinnerState = await activityRow
              .locator(".animate-spin")
              .evaluate((el) => getComputedStyle(el).animationPlayState);
            assert.equal(activitySpinnerState, "running");
            const waitTextBefore = (await activityRow.textContent())?.trim() ?? "";
            assert.match(
              waitTextBefore,
              /\d+\s*(?:秒|s)/u,
              `expected >=5s waitingForModel to render elapsed duration, got: ${waitTextBefore}`,
            );
            await page.waitForTimeout(2_300);
            const waitTextAfter = (await activityRow.textContent())?.trim() ?? "";
            assert.notEqual(
              waitTextAfter,
              waitTextBefore,
              `expected waitingForModel elapsed to advance while visible-blurred: ${JSON.stringify({ waitTextBefore, waitTextAfter })}`,
            );

            // 5. 整轮结束后 data-lcode-live-execution 必须立即从轮次与执行卡片卸载
            await deliver(
              apply(
                "turn_complete",
                { resultType: "success", duration: 18_000 },
                "turn-2",
                Date.now(),
              ),
            );
            const liveExecutionRemaining = await page.evaluate(
              () => document.querySelectorAll('[data-lcode-live-execution="true"]').length,
            );
            assert.equal(liveExecutionRemaining, 0);

            assert.deepEqual(errors, []);
          } finally {
            await page.close();
          }
        },
      );
    }
  },
);
