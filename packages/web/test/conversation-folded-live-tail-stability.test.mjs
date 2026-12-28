import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import * as todos from "./conversation-todo-details-browser.mjs";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const LONG_NARRATION = [
  "Line 1: tag tree verified across worker 39a67308, notices ae3ac78e, and inventory 4fd31987 with full parity.",
  "Line 2: verify:release-state checks completed with zero drift across desktop and remote build manifests.",
  "Line 3: comparing cross-tag notice checksums and confirming cua-broker.d.ts.map remains excluded from release.",
  "Line 4: checking SSH remote branch alignment before tagging and pushing the verified release commit.",
  "Line 5: preparing mirror sync targets for both primary repository and secondary worker deployment remote.",
  "Line 6: final pre-push verification complete, proceeding with tag push command now.",
].join("\n\n");

function assertSteady(label, baseline, current) {
  assert.ok(
    Math.abs(current.cardHeight - baseline.cardHeight) <= 1,
    `${label}: folded card height changed: ${JSON.stringify({ baseline, current })}`,
  );
  assert.ok(
    Math.abs(current.userY - baseline.userY) <= 1,
    `${label}: user message shifted vertically: ${JSON.stringify({ baseline, current })}`,
  );
}

test(
  "L13: unified execution card keeps folded running height steady across output changes, expands full uncapped narration, and uses theme-native scrollbars",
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
      await t.test(`${width}px 统一执行卡片折叠稳高、主题自适应与命令卡细滚动条`, async () => {
        const sessionId = "owner-recovery-session";
        const projection = new ProductProjection(sessionId, "observed");
        let seq = 0;
        const apply = (type, payload, turnId = "turn-1") => {
          const fromSeq = seq;
          const deltas = projection.applyEvent({
            id: `evt-${++seq}`,
            sessionId,
            turnId,
            traceId: "trace-l13",
            sequenceNumber: seq,
            timestamp: new Date(100_000 + seq * 1_000),
            type,
            payload,
          });
          return { fromSeq, toSeq: seq, deltas };
        };
        const apply2 = (type, payload) => apply(type, payload, "turn-2");

        // 填充足够历史轮次以进入贴底跟随态。
        apply("turn_started", {
          turnNumber: 1,
          input: "Prepare release checklist",
          messageId: "u1",
        });
        const previousTodos = todos.addCompletedTodos(apply);
        const filler = Array.from(
          { length: 14 },
          (_, i) => `- Step ${i + 1}: Verified artifact integrity, tag hashes, and mirror parity.`,
        ).join("\n");
        apply("model_streaming", {
          kind: "text_delta",
          delta: filler,
          done: false,
          assistantMessageId: "a1",
        });
        apply("model_streaming", {
          kind: "text_end",
          delta: "",
          done: false,
          assistantMessageId: "a1",
        });
        apply("turn_complete", { resultType: "success", duration: 12_000 });

        // 第 2 轮折叠运行态：TodoWrite + Read + 多行 Bash + 6 段旁白 + 运行中 Bash。
        apply2("turn_started", {
          turnNumber: 2,
          input: "Verify v5.7.4 tags and push remotes",
          messageId: "u2",
        });
        apply2("tool_call_scheduled", {
          toolCallId: "todo-1",
          toolName: "TodoWrite",
          input: {
            todos: [
              { id: "step-1", content: "校验发布标签与校验和", status: "in_progress" },
              { id: "step-2", content: "推送远端仓库并核对一致", status: "pending" },
            ],
          },
        });
        apply2("tool_call_result", {
          toolCallId: "todo-1",
          duration: 1,
          result: { success: true, content: "ok" },
        });
        apply2("tool_call_scheduled", {
          toolCallId: "read-1",
          toolName: "Read",
          input: { file_path: "packages/shared/package.json" },
        });
        apply2("tool_call_result", {
          toolCallId: "read-1",
          duration: 1,
          result: { success: true, content: '{"version":"6.1.2"}' },
        });
        apply2("tool_call_scheduled", {
          toolCallId: "bash-1",
          toolName: "Bash",
          input: {
            command: Array.from(
              { length: 16 },
              (_, i) => `echo "=== verify step ${i + 1} ==="`,
            ).join("\n"),
            description: "Verify tag",
          },
        });
        apply2("tool_call_result", {
          toolCallId: "bash-1",
          duration: 1,
          result: {
            success: true,
            content: Array.from({ length: 24 }, (_, i) => `verified line ${i + 1}`).join("\n"),
          },
        });
        apply2("model_streaming", {
          kind: "text_delta",
          delta: LONG_NARRATION,
          done: false,
          assistantMessageId: "a2-1",
        });
        apply2("model_streaming", {
          kind: "text_end",
          delta: "",
          done: false,
          assistantMessageId: "a2-1",
        });
        apply2("tool_call_scheduled", {
          toolCallId: "bash-2",
          toolName: "Bash",
          input: { command: "git ls-remote origin", description: "Check remote tags" },
        });
        apply2("tool_call_started", { toolCallId: "bash-2", toolName: "Bash" });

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

          const workCard = page.getByTestId("conversation-work-card").last();
          const workHeader = workCard.locator("button[data-history-open]");
          const checklist = workCard.getByTestId("conversation-work-card-checklist");
          await workCard.waitFor({ timeout: 20_000 });
          await page.getByTestId("conversation-live-work-status").waitFor();
          await checklist.waitFor();

          const readGeometry = () =>
            page.evaluate(() => {
              const cards = document.querySelectorAll('[data-testid="conversation-work-card"]');
              const card = cards[cards.length - 1] ?? null;
              const user = [...document.querySelectorAll("*")].find(
                (el) =>
                  el.childNodes.length === 1 &&
                  el.textContent === "Verify v5.7.4 tags and push remotes",
              );
              return {
                cardHeight: card?.getBoundingClientRect().height ?? 0,
                userY: user?.getBoundingClientRect().y ?? 0,
              };
            });

          await page.waitForTimeout(120);
          const baseline = await readGeometry();

          // 1. 折叠运行态展示统一执行卡片与任务清单，桌面端展示「检索 / 命令」胶囊，且卡片严格跟随主题色
          assert.equal(await workHeader.getAttribute("data-history-open"), "false");
          assert.equal(await page.getByText(/Line 1: tag tree verified/).count(), 0);
          assert.ok(await checklist.getByText("校验发布标签与校验和").isVisible());
          if (width >= 1280) {
            assert.match(
              await workCard.getByTestId("conversation-work-card-steps").innerText(),
              /2\/3/,
            );
            assert.match(
              await workCard.getByTestId("conversation-work-card-category-search").innerText(),
              /检索 1/,
            );
            assert.match(
              await workCard.getByTestId("conversation-work-card-category-command").innerText(),
              /命令 2/,
            );

            const themeSamples = await page.evaluate(() => {
              const root = document.documentElement;
              const prevClass = root.className;
              const cards = document.querySelectorAll('[data-testid="conversation-work-card"]');
              const el = cards[cards.length - 1];
              const prevTransition = el.style.transition;
              el.style.transition = "none";
              const readTheme = (className) => {
                root.className = className;
                void el.offsetWidth;
                const s = getComputedStyle(el);
                return { bg: s.backgroundColor, border: s.borderTopColor };
              };
              const kraft = readTheme("theme-kraft");
              const dark = readTheme("dark theme-zai-dark");
              const light = readTheme("theme-zai-light");
              root.className = prevClass;
              el.style.transition = prevTransition;
              return { kraft, dark, light };
            });
            assert.notEqual(themeSamples.kraft.bg, themeSamples.dark.bg);
            assert.notEqual(themeSamples.kraft.bg, themeSamples.light.bg);
            assert.notEqual(themeSamples.kraft.border, themeSamples.dark.border);
          }

          // 2. Bash 实时 outputPreview（行内截断）不增高卡片，上方用户消息纹丝不动
          await deliver(
            apply2("tool_call_progress", {
              toolCallId: "bash-2",
              toolName: "Bash",
              elapsedMs: 2_000,
              outputBytes: 64,
              stdoutBytes: 64,
              stderrBytes: 0,
              outputPreview: {
                text: "Checking remote refs/tags/v5.7.4...\n",
                fullText: "Checking remote refs/tags/v5.7.4...\n",
                totalLines: 1,
                totalBytes: 36,
                linesEstimated: false,
              },
            }),
          );
          await page.getByTestId("conversation-live-bash-tail").waitFor();
          await page.waitForTimeout(80);
          assertSteady("bashTailLine", baseline, await readGeometry());

          // 3. 切到 1 行短旁白流式输出 -> 卡片稳高不回缩，上方零位移
          await deliver(
            apply2("tool_call_result", {
              toolCallId: "bash-2",
              duration: 1,
              result: { success: true, content: "ok" },
            }),
          );
          await deliver(
            apply2("model_streaming", {
              kind: "text_delta",
              delta: "Short 1-line update: pushing tag now.",
              done: false,
              assistantMessageId: "a2-2",
            }),
          );
          await workCard.getByTestId("conversation-work-card-phase-summary").waitFor();
          await page.waitForTimeout(80);
          assertSteady("narration", baseline, await readGeometry());

          // 4. 切到 waitingForModel -> 卡片稳高不回缩，上方零位移
          await deliver(
            apply2("model_streaming", {
              kind: "text_end",
              delta: "",
              done: false,
              assistantMessageId: "a2-2",
            }),
          );
          await deliver(
            apply2("model_network_status", {
              type: "model_request_started",
              attempt: 1,
              requestId: "req-wait",
              querySource: "main_turn",
            }),
          );
          await page.getByTestId("conversation-live-activity-status").waitFor();
          await page.waitForTimeout(80);
          assertSteady("waitingForModel", baseline, await readGeometry());

          // 5. 展开执行卡片：验证完整无上限 6 段旁白 + 命令卡/输出卡内部滚动条 scrollbarWidth === "auto"
          await workHeader.click();
          const collapsedPhases = workCard.locator('[data-work-phase-open="false"] > button');
          while ((await collapsedPhases.count()) > 0) {
            await collapsedPhases.first().click();
          }
          await workCard.getByText(/Line 1: tag tree verified/).waitFor();
          await workCard.getByText(/Line 6: final pre-push verification/).waitFor();
          const narrationMetrics = await page.evaluate(() => {
            const nodes = document.querySelectorAll('[data-assistant-text-variant="narration"]');
            const longNode = [...nodes].find((el) =>
              el.textContent?.includes("Line 1: tag tree verified"),
            );
            const style = longNode ? getComputedStyle(longNode) : null;
            return {
              height: longNode?.getBoundingClientRect().height ?? 0,
              maxHeight: style?.maxHeight ?? null,
              overflowY: style?.overflowY ?? null,
            };
          });
          assert.equal(narrationMetrics.maxHeight, "none");
          assert.notEqual(narrationMetrics.overflowY, "hidden");
          assert.ok(narrationMetrics.height > 140, JSON.stringify(narrationMetrics));

          const bashTool = workCard.locator('[data-tool-call-id="bash-1"]');
          if ((await bashTool.count()) > 0) {
            await bashTool.getByRole("button").first().click();
            await bashTool.getByTestId("tool-command-code").waitFor();
            const scrollProps = await bashTool.evaluate((root) => {
              const cmd = root.querySelector('[data-testid="tool-command-code"] .overflow-auto');
              const out = root.querySelector('[data-testid="bash-output-scroll"]');
              return {
                cmd: cmd ? getComputedStyle(cmd).scrollbarWidth : null,
                out: out ? getComputedStyle(out).scrollbarWidth : null,
              };
            });
            assert.equal(scrollProps.cmd, "auto", JSON.stringify(scrollProps));
            assert.equal(scrollProps.out, "auto", JSON.stringify(scrollProps));
          }

          // 6. 最终回复不能代替漏写的第六项。实时收口和冷加载都应保留未勾选的标题。
          await workHeader.click();
          const unchecked = "Verify the remote references " + "checksum".repeat(24);
          const proposed = Array.from({ length: 6 }, (_, i) => ({
            content: i === 5 ? unchecked.trim() : `Prepare step ${i + 1}`,
            status: "completed",
          }));
          await deliver(
            apply2("tool_call_scheduled", {
              toolCallId: "todo-2",
              toolName: "TodoWrite",
              input: { todos: proposed },
            }),
          );
          // PreToolUse 可改写模型提交的输入，执行卡只展示实际回执中的 5/6。
          const committed = proposed.with(5, { content: unchecked.trim(), status: "in_progress" });
          await deliver(
            apply2("tool_call_result", {
              toolCallId: "todo-2",
              duration: 1,
              result: { success: true, content: JSON.stringify({ todos: committed }) },
            }),
          );
          await deliver(
            apply2("model_streaming", {
              kind: "text_delta",
              delta: "All release tags pushed.",
              done: false,
              assistantMessageId: "a2-final",
            }),
          );
          await deliver(
            apply2("model_streaming", {
              kind: "text_end",
              delta: "",
              done: false,
              assistantMessageId: "a2-final",
            }),
          );
          await deliver(apply2("turn_complete", { resultType: "success", duration: 30_000 }));
          await page.getByText("All release tags pushed.", { exact: true }).waitFor();
          assert.equal(await workCard.getAttribute("data-work-card-state"), "completed");
          assert.equal(await workCard.getByTestId("conversation-work-card-live-bar").count(), 0);
          const checkSummary = async (target, english) => {
            const card = target.getByTestId("conversation-work-card").last();
            const summary = card.getByTestId("conversation-work-card-settled-todo-summary");
            await summary.waitFor();
            assert.match(
              await card.locator("button[data-history-open]").innerText(),
              english ? /Turn ended/ : /本轮已结束/,
            );
            assert.match(await summary.innerText(), english ? /Todos 5\/6/ : /待办 5\/6/);
            assert.match(await summary.innerText(), english ? /Unchecked/ : /未勾选/);
            assert.ok((await summary.textContent()).includes(unchecked.trim()));
            assert.ok(await summary.evaluate((node) => node.scrollWidth <= node.clientWidth));
            await todos.checkSettledTodos(card, committed, english && width === 390);
          };
          await checkSummary(page, false);
          const restored = await browser.newPage({
            viewport: { width: width === 390 ? 320 : width, height: 760 },
            hasTouch: width === 390,
          });
          try {
            await restored.addInitScript((snapshot) => {
              window.__initialProjectedSnapshot = snapshot;
            }, projection.getSnapshot());
            await restored.goto(`${page.url()}&english`, { waitUntil: "commit" });
            await checkSummary(restored, true);
            await todos.checkCompletedTodos(restored, previousTodos, width);
          } finally {
            await restored.close();
          }
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }
  },
);
