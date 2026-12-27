import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function nextPaint(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

test(
  "workflow answers use only the active parent session and disappear on replay",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 760 } });
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/conversation-session-switch-isolation.html?workflowQuestion`,
    );
    const dock = page.getByTestId("workflow-question-dock");
    await page.getByText("ALPHA reply 3").waitFor();
    assert.equal(await dock.count(), 0);
    const select = (id) =>
      page.evaluate((value) => window.__switchIsolationFixture.selectSession(value), id);
    await select("sess-beta");
    await page.getByText("BETA reply 2").waitFor();
    const answer = dock.getByTestId("workflow-question-answer");
    await answer.fill("local draft", { timeout: 5000 });
    await select("sess-alpha");
    await page.getByText("ALPHA reply 3").waitFor();
    assert.equal(await dock.count(), 0);
    await select("sess-beta");
    assert.equal(await answer.inputValue(), "");
    await dock.getByTestId("workflow-question-option").last().click();
    const replay = (stage) =>
      page.evaluate(
        (value) =>
          window.__switchIsolationFixture.emitReplayableSnapshot("sess-beta", value, value),
        stage,
      );
    await replay("otherInput");
    await page.getByText("Main agent prompt").first().waitFor();
    assert.equal(await dock.isVisible(), false);
    await replay("ownerLost");
    await page.getByText("Main agent prompt").first().waitFor({ state: "hidden" });
    assert.ok(!(await answer.isVisible()) || (await answer.isDisabled()));
    await replay("ready");
    assert.equal(await answer.inputValue(), "B");
    await dock.getByTestId("workflow-question-submit").click();
    await dock.getByTestId("workflow-question-error").waitFor();
    const commands = await page.evaluate(() => window.__switchIsolationFixture.commands);
    assert.equal(commands.length, 1);
    assert.equal(commands[0].type, "resolveWorkflowQuestion");
    assert.equal(commands[0].sessionId, "sess-beta");
    assert.deepEqual(commands[0].payload, { runId: "run-beta", qid: "q-beta", answer: "B" });
    await page.evaluate(() =>
      window.__switchIsolationFixture.emitReplayableSnapshot("sess-beta", "Resolved"),
    );
    await dock.waitFor({ state: "detached" });
  },
);

test(
  "session switch and new draft isolate timeline DOM, clear inline mask, prune detached ResizeObservers, and block stale importedShare",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);

    for (const width of [1280, 390]) {
      await t.test(`${width}px 会话切换与新建草稿 DOM / 观察者 / 导入分享块隔离`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 760 } });
        page.setDefaultTimeout(20_000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text());
        });

        await page.addInitScript(() => {
          const NativeResizeObserver = window.ResizeObserver;
          const observedByInstance = new Map();
          window.__getDisconnectedObservedTurnCount = () => {
            let count = 0;
            for (const set of observedByInstance.values()) {
              for (const el of set) {
                if (
                  el instanceof Element &&
                  el.hasAttribute("data-v4-turn-unit") &&
                  !el.isConnected
                ) {
                  count += 1;
                }
              }
            }
            return count;
          };
          window.ResizeObserver = class {
            constructor(callback) {
              this.tracked = new Set();
              observedByInstance.set(this, this.tracked);
              this.native = new NativeResizeObserver((entries) => callback(entries, this));
            }
            observe(target, options) {
              this.tracked.add(target);
              this.native.observe(target, options);
            }
            unobserve(target) {
              this.tracked.delete(target);
              this.native.unobserve(target);
            }
            disconnect() {
              this.tracked.clear();
              observedByInstance.delete(this);
              this.native.disconnect();
            }
          };
        });

        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/conversation-session-switch-isolation.html`,
          { timeout: 60_000 },
        );

        // 等待 sess-alpha 消息与 importedShare 只读块挂载
        try {
          await page.getByText("ALPHA reply 3").waitFor();
          await page.getByText("IMPORTED_ALPHA_SHARE_ASSISTANT_REPLY").waitFor();
        } catch (error) {
          throw new Error(
            `Fixture wait failed: ${error instanceof Error ? error.message : String(error)}\nPage errors:\n${errors.join("\n")}`,
          );
        }
        await nextPaint(page);

        // 1. 离底上滚，使 messageLayer 写入命令式内联 maskImage / maskPosition / maskSize
        const alphaState = await page.evaluate(async () => {
          const scroller = document.querySelector('[data-v4-timeline-scroll="true"]');
          const msgLayer = document.querySelector('[data-v4-timeline-message-layer="true"]');
          const vHist = document.querySelector('[data-v4-timeline-virtual-history="true"]');
          const dock = document.querySelector('[data-v4-composer-dock="true"]');
          scroller.scrollTop = 120;
          scroller.dispatchEvent(new Event("scroll"));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          window.__alphaMsgLayer = msgLayer;
          window.__alphaVHist = vHist;
          window.__composerDock = dock;
          return {
            maskImage: msgLayer?.style.maskImage ?? "",
            maskPosition: msgLayer?.style.maskPosition ?? "",
            turnUnitKeys: [...document.querySelectorAll("[data-v4-turn-unit-key]")].map((el) =>
              el.getAttribute("data-v4-turn-unit-key"),
            ),
          };
        });
        assert.ok(
          alphaState.maskImage.startsWith("linear-gradient("),
          `离底滚动应写入内联遮罩: ${JSON.stringify(alphaState)}`,
        );
        assert.ok(
          alphaState.turnUnitKeys.every((key) => key?.startsWith("sess-alpha:")),
          `虚拟项 key 应带 sess-alpha 前缀: ${JSON.stringify(alphaState.turnUnitKeys)}`,
        );

        // 2. 切到「新建任务」草稿态，并同步用 MutationObserver 捕捉首帧是否存在旧分享块或旧轮次残留
        const draftCheck = await page.evaluate(async () => {
          const scroller = document.querySelector('[data-v4-timeline-scroll="true"]');
          let sawShareDuringDraft = false;
          let sawTurnInsideWelcome = false;
          const mo = new MutationObserver(() => {
            const welcome = document.querySelector('[data-v4-welcome-region="true"]');
            if (welcome) {
              if (welcome.querySelector('[data-v4-turn-unit="true"]')) {
                sawTurnInsideWelcome = true;
              }
              if (document.body.textContent?.includes("IMPORTED_ALPHA_SHARE_ASSISTANT_REPLY")) {
                sawShareDuringDraft = true;
              }
            }
          });
          mo.observe(scroller, { subtree: true, childList: true, attributes: true });
          window.__switchIsolationFixture.startDraft();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          mo.disconnect();
          const welcome = document.querySelector('[data-v4-welcome-region="true"]');
          const chatEmpty = document.querySelector('[data-testid="chat-empty"]');
          const dock = document.querySelector('[data-v4-composer-dock="true"]');
          return {
            sawShareDuringDraft,
            sawTurnInsideWelcome,
            alphaMsgLayerDisconnected: window.__alphaMsgLayer?.isConnected === false,
            alphaVHistDisconnected: window.__alphaVHist?.isConnected === false,
            alphaOldMaskCleared:
              (window.__alphaMsgLayer?.style.maskImage ?? "") === "" &&
              (window.__alphaMsgLayer?.style.maskPosition ?? "") === "" &&
              (window.__alphaMsgLayer?.style.maskSize ?? "") === "",
            welcomeExists: Boolean(welcome),
            welcomeIsNewNode: welcome !== window.__alphaMsgLayer,
            chatEmptyIsNewNode: chatEmpty !== window.__alphaVHist,
            welcomeMaskEmpty: (welcome?.style.maskImage ?? "") === "",
            turnUnitsRemaining: document.querySelectorAll('[data-v4-turn-unit="true"]').length,
            hasGreeting: Boolean(document.querySelector('[data-v4-draft-greeting="true"]')),
            hasAlphaText: document.body.textContent?.includes("ALPHA reply") ?? false,
            hasImportedShareText:
              document.body.textContent?.includes("IMPORTED_ALPHA_SHARE_ASSISTANT_REPLY") ?? false,
            composerDockPreserved: dock === window.__composerDock,
            disconnectedObservedTurns: window.__getDisconnectedObservedTurnCount(),
          };
        });

        assert.equal(draftCheck.sawTurnInsideWelcome, false, "草稿欢迎区绝不能出现旧轮次 DOM");
        assert.equal(draftCheck.sawShareDuringDraft, false, "切草稿首帧绝不能泄漏旧 importedShare");
        assert.equal(draftCheck.alphaMsgLayerDisconnected, true, "旧消息层 DOM 必须整棵卸载");
        assert.equal(draftCheck.alphaVHistDisconnected, true, "旧虚拟历史 DOM 必须整棵卸载");
        assert.equal(draftCheck.alphaOldMaskCleared, true, "旧消息层内联 mask 必须在 cleanup 清空");
        assert.equal(draftCheck.welcomeExists, true);
        assert.equal(draftCheck.welcomeIsNewNode, true, "草稿欢迎区必须是全新 DOM 节点");
        assert.equal(draftCheck.chatEmptyIsNewNode, true, "chat-empty 必须是全新 DOM 节点");
        assert.equal(draftCheck.welcomeMaskEmpty, true, "新欢迎区不能携带旧 mask 样式");
        assert.equal(draftCheck.turnUnitsRemaining, 0);
        assert.equal(draftCheck.hasGreeting, true);
        assert.equal(draftCheck.hasAlphaText, false);
        assert.equal(draftCheck.hasImportedShareText, false);
        assert.equal(draftCheck.composerDockPreserved, true, "底部 composer dock 应原地保留不重挂");
        assert.equal(
          draftCheck.disconnectedObservedTurns,
          0,
          "卸载的旧 turn-unit 不得滞留在 ResizeObserver 中",
        );

        // 3. 切回 sess-alpha，再直接切到共享 turnId 的 sess-beta（覆盖跨会话切换、fork 撞键、desktop-continuous 与 web-remote-replayable）
        await page.evaluate(() => window.__switchIsolationFixture.selectSession("sess-alpha"));
        await page.getByText("ALPHA reply 3").waitFor();
        await page.getByText("IMPORTED_ALPHA_SHARE_ASSISTANT_REPLY").waitFor();
        await nextPaint(page);

        await page.evaluate(() => {
          window.__alphaMsgLayer2 = document.querySelector(
            '[data-v4-timeline-message-layer="true"]',
          );
          window.__alphaVHist2 = document.querySelector(
            '[data-v4-timeline-virtual-history="true"]',
          );
          window.__switchIsolationFixture.selectSession("sess-beta");
        });
        await page.getByText("BETA reply 2").waitFor();
        await nextPaint(page);

        const betaCheck = await page.evaluate(() => {
          const betaMsgLayer = document.querySelector('[data-v4-timeline-message-layer="true"]');
          const betaVHist = document.querySelector('[data-v4-timeline-virtual-history="true"]');
          window.__betaMsgLayer = betaMsgLayer;
          return {
            alphaMsgLayerDisconnected: window.__alphaMsgLayer2?.isConnected === false,
            alphaVHistDisconnected: window.__alphaVHist2?.isConnected === false,
            betaMsgLayerIsFresh: betaMsgLayer !== window.__alphaMsgLayer2,
            betaVHistIsFresh: betaVHist !== window.__alphaVHist2,
            hasAlphaText: document.body.textContent?.includes("ALPHA reply") ?? false,
            hasImportedShareText:
              document.body.textContent?.includes("IMPORTED_ALPHA_SHARE_ASSISTANT_REPLY") ?? false,
            turnUnitKeys: [...document.querySelectorAll("[data-v4-turn-unit-key]")].map((el) =>
              el.getAttribute("data-v4-turn-unit-key"),
            ),
            disconnectedObservedTurns: window.__getDisconnectedObservedTurnCount(),
          };
        });

        assert.equal(betaCheck.alphaMsgLayerDisconnected, true);
        assert.equal(betaCheck.alphaVHistDisconnected, true);
        assert.equal(betaCheck.betaMsgLayerIsFresh, true);
        assert.equal(betaCheck.betaVHistIsFresh, true);
        assert.equal(betaCheck.hasAlphaText, false);
        assert.equal(betaCheck.hasImportedShareText, false);
        assert.ok(
          betaCheck.turnUnitKeys.length >= 2 &&
            betaCheck.turnUnitKeys.every((key) => key?.startsWith("sess-beta:")),
          `sess-beta 虚拟项 key 必须与 sess-alpha 隔离: ${JSON.stringify(betaCheck.turnUnitKeys)}`,
        );
        assert.equal(betaCheck.disconnectedObservedTurns, 0);

        // 4. 同会话 desktop-continuous 在线增量与 web-remote-replayable 快照恢复均保持原地消息层不重挂
        await page.evaluate(() =>
          window.__switchIsolationFixture.emitContinuousDelta(
            "sess-beta",
            "BETA_CONTINUOUS_ONLINE_DELTA",
          ),
        );
        await page.getByText("BETA_CONTINUOUS_ONLINE_DELTA").waitFor();

        await page.evaluate(() =>
          window.__switchIsolationFixture.emitReplayableSnapshot(
            "sess-beta",
            "BETA_REPLAYABLE_RECOVERY_SNAPSHOT",
          ),
        );
        await page.getByText("BETA_REPLAYABLE_RECOVERY_SNAPSHOT").waitFor();

        const sameSessionStability = await page.evaluate(() => ({
          sameMessageLayer:
            document.querySelector('[data-v4-timeline-message-layer="true"]') ===
            window.__betaMsgLayer,
          hasAlphaText: document.body.textContent?.includes("ALPHA reply") ?? false,
        }));
        assert.equal(
          sameSessionStability.sameMessageLayer,
          true,
          "同会话 continuous/replayable 更新不得重挂消息层",
        );
        assert.equal(sameSessionStability.hasAlphaText, false);
        assert.deepEqual(errors, []);

        await page.close();
      });
    }
  },
);
