import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

function buildTicket46Session(ProductProjection, { includeOlderTurns = true } = {}) {
  const sessionId = "owner-recovery-session";
  const projection = new ProductProjection(sessionId, "observed");
  const baseNow = Date.now() - 17 * 60 * 1000 - 47 * 1000;
  let seq = 0;
  const apply = (turnId, type, payload, offsetMs = seq * 500) =>
    projection.applyEvent({
      id: `t46-${++seq}`,
      sessionId,
      turnId,
      traceId: `trace-${turnId}`,
      sequenceNumber: seq,
      timestamp: new Date(baseNow + offsetMs),
      type,
      payload,
    });

  if (includeOlderTurns) {
    const olderTurns = [
      [
        1,
        "梳理资料节点排除规则与后端 VO 字段",
        "已核对 MpApplicationAssignTree 与 FormContextVO，确认需要在后端 VO、业务前端树组件和 SQL 模板三处同步支持 excludeNodeCodes，并兼容旧配置节点。",
      ],
      [
        2,
        "先完成后端 VO 与 SQL 幂等模板，再继续前端",
        "已完成 FormContextVO/DetailVO 字段扩展及微信小程序_1.sql 幂等模板，后端编译通过，接下来继续推进前端与小程序扩展。",
      ],
    ];
    for (const [index, prompt, reply] of olderTurns) {
      const turnId = `turn-old-${index}`;
      apply(turnId, "turn_started", {
        turnNumber: index,
        input: prompt,
        messageId: `u-old-${index}`,
      });
      for (let step = 0; step < 3; step += 1) {
        const callId = `old-${index}-read-${step}`;
        apply(turnId, "tool_call_scheduled", {
          toolCallId: callId,
          toolName: "Read",
          input: { file_path: `src/module-${index}/file-${step}.ts` },
        });
        apply(turnId, "tool_call_result", {
          toolCallId: callId,
          duration: 30,
          result: { success: true, content: "ok" },
        });
      }
      apply(turnId, "model_streaming", {
        kind: "text_delta",
        delta: reply,
        done: false,
        assistantMessageId: `a-old-${index}`,
      });
      apply(turnId, "model_streaming", {
        kind: "text_end",
        delta: "",
        done: false,
        assistantMessageId: `a-old-${index}`,
      });
      apply(turnId, "turn_complete", {
        response: reply,
        tokenCount: 1200,
        toolCallCount: 3,
        duration: 185_000,
        resultType: "success",
      });
    }
  }

  // 当前运行轮（复现工单 #46：输入「继续」、多分类步骤、带告警退出码、带 TodoWrite 清单、用时 17 分 47 秒）
  const liveTurn = "turn-live";
  apply(
    liveTurn,
    "turn_started",
    { turnNumber: includeOlderTurns ? 3 : 1, input: "继续", messageId: "u-live" },
    0,
  );
  const todos = [
    [
      "t1",
      "业务系统后端 (app-crops): 完成 FormContextVO/DetailVO、MpApplicationAttachment",
      "in_progress",
    ],
    [
      "t2",
      "业务系统前端: CmonFile 增加 excludeNodeCodes、MpApplicationAssignTree 排除节点",
      "pending",
    ],
    ["t3", "SQL: 补充资料节点配置说明与幂等模板（微信小程序_1.sql）", "pending"],
    ["t4", "微信小程序前端: 接口层、wh-attachment-list 扩展、新增分组组件", "pending"],
    ["t5", "构建与验证: 后端编译、小程序构建/检查、业务前端检查", "pending"],
  ].map(([id, content, status]) => ({ id, content, status }));
  apply(liveTurn, "tool_call_scheduled", {
    toolCallId: "todo-live",
    toolName: "TodoWrite",
    input: { todos },
  });
  apply(liveTurn, "tool_call_result", {
    toolCallId: "todo-live",
    duration: 5,
    result: { success: true, content: "ok" },
  });

  for (let i = 0; i < 6; i += 1) {
    const id = `live-read-${i}`;
    apply(liveTurn, "tool_call_scheduled", {
      toolCallId: id,
      toolName: "Read",
      input: { file_path: `app-crops/src/Attachment${i}.java` },
    });
    apply(liveTurn, "tool_call_result", {
      toolCallId: id,
      duration: 15,
      result: { success: true, content: "ok" },
    });
  }
  apply(liveTurn, "tool_call_scheduled", {
    toolCallId: "live-bash-warn",
    toolName: "Bash",
    input: { description: "Run miniapp lint check", command: "pnpm lint" },
  });
  apply(liveTurn, "tool_call_result", {
    toolCallId: "live-bash-warn",
    duration: 40,
    result: { success: true, content: "miniapp-check exit: 1" },
  });
  apply(liveTurn, "tool_call_scheduled", {
    toolCallId: "live-edit",
    toolName: "Edit",
    input: { file_path: "app-crops/src/FormContextVO.java", old_string: "a", new_string: "b" },
  });
  apply(liveTurn, "tool_call_result", {
    toolCallId: "live-edit",
    duration: 20,
    result: { success: true, content: "ok" },
  });
  apply(liveTurn, "model_network_status", {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-live",
    querySource: "main_turn",
  });
  apply(liveTurn, "model_wait_prepared", { requestId: "req-live", work: { changedFiles: 1 } });

  const fullSnapshot = structuredClone(projection.getSnapshot());
  const allRows = fullSnapshot.rows.window;
  if (!includeOlderTurns) return { initialSnapshot: fullSnapshot, allRows };

  const liveTurnId = allRows.at(-1)?.turnId;
  const liveOnlyWindow = allRows.filter((row) => row.turnId === liveTurnId);
  assert.ok(liveOnlyWindow.length > 0 && liveOnlyWindow.length < allRows.length);
  return {
    initialSnapshot: {
      ...fullSnapshot,
      rows: {
        ...fullSnapshot.rows,
        window: liveOnlyWindow,
        firstRowId: allRows[0].rowId,
        totalCount: allRows.length,
      },
    },
    allRows,
  };
}

async function readCardHeaderMetrics(liveCard) {
  return liveCard.evaluate((card) => {
    const header = card.querySelector("[data-conversation-history-header]");
    const button = card.querySelector("button[data-history-open]");
    const title = button?.querySelector(":scope > span");
    const steps = card.querySelector('[data-testid="conversation-work-card-steps"]');
    const searchCat = card.querySelector('[data-testid="conversation-work-card-category-search"]');
    const duration = card.querySelector('[data-testid="conversation-work-card-duration"]');
    const warning = header?.querySelector(
      'button[aria-label="工作记录有异常详情"], button[aria-label="Work history has warnings"]',
    );
    const moment = card.querySelector('[data-testid="conversation-moment-picker"]');
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    };
    const overlaps = (a, b) =>
      Boolean(
        a &&
        b &&
        a.width > 1 &&
        b.width > 1 &&
        !(
          a.right <= b.left + 0.5 ||
          b.right <= a.left + 0.5 ||
          a.bottom <= b.top + 0.5 ||
          b.bottom <= a.top + 0.5
        ),
      );
    const isVisible = (el) => {
      if (!el) return false;
      const s = getComputedStyle(el);
      return (
        s.display !== "none" && s.visibility !== "hidden" && el.getBoundingClientRect().width > 2
      );
    };
    const btnBox = box(button);
    const durBox = box(duration);
    const warnBox = box(warning);
    const momBox = box(moment);
    const titleBox = box(title);
    return {
      cardWidth: card.getBoundingClientRect().width,
      buttonHeight: btnBox?.height ?? 0,
      buttonOverflowPx: button ? button.scrollWidth - button.clientWidth : 0,
      durationOutsideButton: Boolean(
        durBox && btnBox && durBox.width > 1 && durBox.right > btnBox.right + 1,
      ),
      durationOverlapsWarning: overlaps(durBox, warnBox),
      durationOverlapsMoment: overlaps(durBox, momBox),
      warningOverlapsMoment: overlaps(warnBox, momBox),
      titleHidden: title?.getAttribute("data-work-card-title-hidden") === "true",
      titleBoxWidth: titleBox?.width ?? 0,
      stepsVisible: isVisible(steps),
      categoryVisible: isVisible(searchCat),
    };
  });
}

function assertHeaderNoOverlap(metrics) {
  assert.ok(metrics.buttonHeight <= 48, `顶栏必须维持紧凑单行: ${JSON.stringify(metrics)}`);
  assert.ok(metrics.buttonOverflowPx <= 1, `顶栏按钮不得水平溢出: ${JSON.stringify(metrics)}`);
  assert.equal(metrics.durationOutsideButton, false, JSON.stringify(metrics));
  assert.equal(metrics.durationOverlapsWarning, false, JSON.stringify(metrics));
  assert.equal(metrics.durationOverlapsMoment, false, JSON.stringify(metrics));
  assert.equal(metrics.warningOverlapsMoment, false, JSON.stringify(metrics));
}

test(
  "L16 (#46): execution card header stays single-row with zero overlap and hides truncated title; collapsed multi-turn sessions backfill viewport history",
  { timeout: 180_000 },
  async (t) => {
    const { ProductProjection } = await tsImport(
      new URL(
        "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection.ts",
        import.meta.url,
      ).href,
      import.meta.url,
    );
    const { browser, port } = await startWorkflowProgressBrowser(t);

    for (const scenario of [
      { width: 1280, height: 800, english: false },
      { width: 599, height: 868, english: false },
      { width: 390, height: 844, english: false },
      { width: 320, height: 700, english: true },
    ]) {
      await t.test(
        `${scenario.width}×${scenario.height} (${scenario.english ? "en" : "zh"}) header zero-overlap & collapsed viewport backfill`,
        async () => {
          const { initialSnapshot, allRows } = buildTicket46Session(ProductProjection, {
            includeOlderTurns: true,
          });
          const page = await browser.newPage({
            viewport: { width: scenario.width, height: scenario.height },
            hasTouch: scenario.width <= 430,
          });
          const errors = [];
          page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
          try {
            await page.addInitScript(
              ({ snapshot, historyRows }) => {
                window.__initialProjectedSnapshot = snapshot;
                window.__projectedHistoryRows = historyRows;
                window.__projectedRowsRangeRequests = [];
              },
              { snapshot: initialSnapshot, historyRows: allRows },
            );
            await page.goto(
              `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery${
                scenario.english ? "&english" : ""
              }`,
              { waitUntil: "commit" },
            );

            // 1. 折叠态视口历史有界补齐
            const liveCard = page.getByTestId("conversation-work-card").last();
            await liveCard.waitFor({ timeout: 60_000 });
            await page.waitForFunction(
              () => document.querySelectorAll('[data-v4-turn-unit="true"]').length >= 3,
              { timeout: 15_000 },
            );
            await page.evaluate(
              () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
            );

            const backfill = await page.evaluate(() => {
              const scroll = document.querySelector('[data-v4-timeline-scroll="true"]');
              const lastCard = [
                ...document.querySelectorAll('[data-testid="conversation-work-card"]'),
              ].at(-1);
              const dock = document.querySelector('[data-v4-composer-dock="true"]');
              const lastRect = lastCard?.getBoundingClientRect();
              const dockRect = dock?.getBoundingClientRect();
              return {
                turnUnits: document.querySelectorAll('[data-v4-turn-unit="true"]').length,
                requestCount: (window.__projectedRowsRangeRequests ?? []).length,
                scrollHeight: scroll?.scrollHeight ?? 0,
                clientHeight: scroll?.clientHeight ?? 0,
                gapBelowLiveCard:
                  lastRect && dockRect ? Math.round(dockRect.top - lastRect.bottom) : null,
              };
            });
            assert.ok(
              backfill.requestCount >= 1 && backfill.requestCount <= 3,
              JSON.stringify(backfill),
            );
            assert.ok(backfill.turnUnits >= 3, JSON.stringify(backfill));
            assert.ok(backfill.scrollHeight > backfill.clientHeight, JSON.stringify(backfill));
            assert.ok(
              backfill.gapBelowLiveCard !== null && backfill.gapBelowLiveCard < 80,
              JSON.stringify(backfill),
            );

            // 2. 顶栏零溢出零重叠与标题整段隐藏验证
            const metrics = await readCardHeaderMetrics(liveCard);
            assertHeaderNoOverlap(metrics);
            if (scenario.width >= 1280) {
              assert.equal(metrics.titleHidden, false, JSON.stringify(metrics));
              assert.equal(metrics.stepsVisible, true, JSON.stringify(metrics));
              assert.equal(metrics.categoryVisible, true, JSON.stringify(metrics));
            } else if (scenario.width === 599) {
              assert.equal(metrics.titleHidden, false, JSON.stringify(metrics));
              assert.equal(metrics.categoryVisible, false, JSON.stringify(metrics));
            } else {
              assert.equal(metrics.stepsVisible, false, JSON.stringify(metrics));
              assert.equal(metrics.categoryVisible, false, JSON.stringify(metrics));
              assert.equal(metrics.titleHidden, true, JSON.stringify(metrics));
              assert.ok(metrics.titleBoxWidth <= 2, JSON.stringify(metrics));
            }

            // 3. 选中「时刻」后右侧扩展仍零溢出零重叠
            const momentButton = liveCard.getByTestId("conversation-moment-picker");
            if ((await momentButton.count()) > 0) {
              await momentButton.click();
              const menuItem = page.getByRole("menuitemradio").first();
              await menuItem.waitFor({ timeout: 5_000 });
              await menuItem.click();
              await liveCard.getByTestId("conversation-moment-latest").waitFor({ timeout: 5_000 });
              await page.evaluate(
                () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
              );
              assertHeaderNoOverlap(await readCardHeaderMetrics(liveCard));
            }
            assert.deepEqual(errors, []);
          } finally {
            await page.close();
          }
        },
      );
    }

    await t.test(
      "single-turn session without older history triggers 0 backfill requests",
      async () => {
        const { initialSnapshot, allRows } = buildTicket46Session(ProductProjection, {
          includeOlderTurns: false,
        });
        const page = await browser.newPage({ viewport: { width: 599, height: 868 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
        try {
          await page.addInitScript(
            ({ snapshot, historyRows }) => {
              window.__initialProjectedSnapshot = snapshot;
              window.__projectedHistoryRows = historyRows;
              window.__projectedRowsRangeRequests = [];
            },
            { snapshot: initialSnapshot, historyRows: allRows },
          );
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
            { waitUntil: "commit" },
          );
          await page.getByTestId("conversation-work-card").first().waitFor({ timeout: 30_000 });
          await page.waitForTimeout(250);
          assert.equal(
            await page.evaluate(() => window.__projectedRowsRangeRequests?.length ?? 0),
            0,
          );
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      },
    );
  },
);
