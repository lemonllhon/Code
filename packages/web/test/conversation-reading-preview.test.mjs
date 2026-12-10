import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const exitDetail = /此前步骤「Main worktree regression」中，fixture check 返回退出码 1/;

test(
  "unplanned document actions offer one moment per activity on desktop and mobile",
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
      input: "Review release documentation",
      messageId: "user",
    });
    for (const [toolName, paths] of [
      ["Read", ["guide.md", "notes.md"]],
      ["Edit", ["README.md", "README_zh.md", "AGENTS.md"]],
    ]) {
      for (const path of paths) {
        const toolCallId = String(seq);
        apply("tool_call_scheduled", { toolCallId, toolName, input: { file_path: path } });
        apply("tool_call_result", {
          toolCallId,
          duration: 1,
          result: { success: true, content: "OK" },
        });
      }
    }
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.addInitScript((snapshot) => {
        window.__initialProjectedSnapshot = snapshot;
      }, projection.getSnapshot());
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery`,
      );
      const picker = page.getByTestId("conversation-moment-picker");
      await picker.click({ timeout: 15000 });
      const choices = page.getByRole("menuitemradio");
      assert.equal(await choices.count(), 2);
      await page.getByRole("menuitemradio", { name: /更新项目文档/ }).click();
      const selected = page.getByTestId("conversation-selected-moment");
      await selected
        .getByText(/README_zh\.md/)
        .first()
        .waitFor({ timeout: 5000 });
      assert.doesNotMatch(await selected.innerText(), /guide\.md|notes\.md/);
      await page.getByTestId("conversation-moment-latest").click();
      await selected.waitFor({ state: "detached" });
      await page.close();
    }
  },
);

test(
  "cold open shows no temporary body and paints the latest real reply at the tail",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(() => {
        window.__readingGate = new Promise((resolve) => {
          window.__openReadingGate = resolve;
        });
      });
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&reading-preview&reading-long`,
      );
      const editor = page.getByTestId("v4-composer-input");
      await page
        .waitForFunction(() => window.__readingSubscribeStarted)
        .catch((error) => {
          throw new Error(`Subscription did not start: ${errors.join("\n")}`, { cause: error });
        });
      await editor.fill("Unsent draft during recovery");
      await editor.press("Enter");
      assert.equal((await editor.innerText()).trim(), "Unsent draft during recovery");
      assert.equal(await page.evaluate(() => window.__ownerRecovery.commands.length), 0);
      assert.equal(await page.evaluate(() => window.__readingOpenResults.length), 0);
      assert.equal(await page.getByTestId("reading-placeholder").count(), 0);
      assert.equal(await page.getByText("Indexed fixture message", { exact: true }).count(), 0);
      assert.equal(await page.getByText("Last saved question", { exact: true }).count(), 0);
      assert.equal(await page.evaluate(() => Boolean(window.__readingIndexRequested)), false);
      // 用浏览器的函数调用计数验证首帧只为实际时间线整理轮次，避免靠机器耗时判定。
      const profiler = await page.context().newCDPSession(page);
      await profiler.send("Profiler.enable");
      await profiler.send("Profiler.startPreciseCoverage", { callCount: true });
      await page.evaluate(() => {
        window.__firstTimelineFrame = new Promise((resolve) => {
          const observe = () => {
            const timeline = document.querySelector("[data-v4-timeline-scroll]");
            const layer = timeline?.querySelector("[data-v4-timeline-message-layer]");
            if (!layer || getComputedStyle(layer).visibility !== "visible") {
              requestAnimationFrame(observe);
              return;
            }
            const bounds = timeline.getBoundingClientRect();
            const text = document
              .elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 58)
              ?.closest("[data-v4-turn-unit]")
              ?.getAttribute("data-turn-id");
            const tail = Array.from(layer.querySelectorAll("p")).find(
              (paragraph) => paragraph.textContent === "Latest reply ends here",
            );
            const rect = tail?.getBoundingClientRect();
            resolve({
              text,
              nearBottom: timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 3,
              tailVisible:
                rect !== undefined && rect.top >= bounds.top && rect.bottom <= bounds.bottom,
            });
          };
          requestAnimationFrame(observe);
        });
        window.__openReadingGate();
      });
      const firstFrame = await page.evaluate(() => window.__firstTimelineFrame);
      assert.equal(firstFrame.nearBottom, true, JSON.stringify(firstFrame));
      assert.equal(firstFrame.tailVisible, true, JSON.stringify(firstFrame));
      const { result } = await profiler.send("Profiler.takePreciseCoverage");
      await profiler.detach();
      const callCount = (name) =>
        result
          .flatMap((script) => script.functions)
          .filter((fn) => fn.functionName === name)
          .reduce((total, fn) => total + fn.ranges[0].count, 0);
      const visibleTimelineCount = callCount("splitConversationTimelineLiveTail");
      assert.ok(visibleTimelineCount > 0);
      assert.equal(callCount("buildConversationTurnRenderUnits"), visibleTimelineCount);
      assert.equal((await editor.innerText()).trim(), "Unsent draft during recovery");
      await page.waitForFunction(() =>
        window.__readingOpenResults.some((p) => p.status === "success"),
      );
      await page.getByRole("button", { name: "Select turns to share" }).click();
      const sharePanel = page.getByTestId("conversation-share-selection-panel");
      await sharePanel.waitFor();
      assert.equal(await sharePanel.getByRole("checkbox").count(), 30);
      assert.equal(
        await sharePanel.getByRole("button", { name: "History question 29" }).count(),
        1,
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);

test(
  "switching sessions discards the previous session's late initial frame",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    await page.addInitScript(() => {
      window.__readingGate = new Promise((resolve) => {
        window.__openReadingGate = resolve;
      });
    });
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&reading-preview&reading-switch`,
    );
    await page.waitForFunction(() => window.__readingSubscribeStarted);
    await page.getByRole("button", { name: "Switch saved session" }).click();
    await page.getByText("Second session only", { exact: true }).waitFor();
    await page.evaluate(async () => {
      window.__openReadingGate();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.equal(await page.getByText("Saved session message", { exact: true }).count(), 0);
    assert.equal(await page.getByText("Second session only", { exact: true }).isVisible(), true);
  },
);

test(
  "long work collapses into traceable phases and leaves the final reply visible",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.goto(
      "http://127.0.0.1:" +
        port +
        "/test/fixtures/conversation-send.html?owner-recovery&reading-work",
      { waitUntil: "commit" },
    );
    await page.getByText("Release verification finished.", { exact: true }).waitFor({
      timeout: 60_000,
    });
    const history = page.locator("button[data-history-open]").first();
    assert.equal(await history.getAttribute("data-history-open"), "false");
    const historyBox = await history.boundingBox();
    const messageBox = await page
      .getByText("Release verification finished.", { exact: true })
      .boundingBox();
    assert.ok(
      historyBox && messageBox && Math.abs(historyBox.x - messageBox.x) < 2,
      JSON.stringify({ historyBox, messageBox }),
    );
    await history.click();
    const phase = page.getByRole("button", { name: "Verify release baseline", exact: true });
    const processNote = page
      .getByTestId("v4-row-3")
      .getByText("Checking the baseline before the release.", { exact: true });
    await phase.click();
    await processNote.waitFor();
    await phase.click();
    await processNote.waitFor({ state: "hidden" });
    assert.equal(
      await page.getByText("Release verification finished.", { exact: true }).isVisible(),
      true,
    );
    await page.goto(
      "http://127.0.0.1:" +
        port +
        "/test/fixtures/conversation-send.html?owner-recovery&reading-work&reading-live",
      { waitUntil: "commit" },
    );
    const workStatus = page.getByTestId("conversation-live-work-status");
    await workStatus
      .getByText(/node scripts\/verify-release\.mjs --tag/)
      .waitFor({ timeout: 60_000 });
    assert.match(await workStatus.innerText(), /终端/);
    assert.match(await workStatus.innerText(), /正在执行/);
    assert.equal(await page.getByTestId("chat-loading").count(), 0);
    assert.doesNotMatch(await history.innerText(), /Read back tag/);
    assert.doesNotMatch(await workStatus.innerText(), /Read back tag/);
    assert.doesNotMatch(await history.innerText(), /Main worktree regression|退出码/);
    const warning = page.getByRole("button", { name: "工作记录有异常详情", exact: true }).first();
    await warning.hover();
    const hint = page.getByRole("tooltip");
    await hint.waitFor();
    assert.match(await hint.innerText(), exitDetail);
    await page.keyboard.press("Escape");
    await hint.waitFor({ state: "detached" });
    await page.mouse.move(0, 0);
    await warning.focus();
    await hint.waitFor();
    await page.keyboard.press("Escape");
    assert.equal(
      await page.getByText("Checking the baseline before the release.", { exact: true }).count(),
      0,
    );
    assert.equal(await history.getAttribute("data-history-open"), "false");
    await history.click();
    await page.getByText("Checking the baseline before the release.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Verify release baseline", exact: true }).click();
    await page.evaluate(() => window.__advanceReadingWork());
    const mirrorCommand = /node scripts\/verify-release\.mjs --mirror/;
    await workStatus.getByText(mirrorCommand).waitFor();
    assert.equal(await page.getByText(mirrorCommand).filter({ visible: true }).count(), 1);
    await page.getByRole("button", { name: "Verify published tag", exact: true }).click();
    await page.getByText(mirrorCommand).filter({ visible: true }).waitFor();
    assert.equal(await workStatus.count(), 0);
    assert.equal(await history.getAttribute("data-history-open"), "true");
    assert.equal(
      await page
        .getByRole("button", { name: "Verify release baseline", exact: true })
        .getAttribute("aria-expanded"),
      "true",
    );
    const failure = /此前操作「Main worktree regression」执行失败/;
    assert.equal(await page.getByText(failure).count(), 0);
    await warning.hover();
    await hint.waitFor();
    assert.match(await hint.innerText(), failure);
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.__finishReadingWork());
    await page.getByText("Live verification finished.", { exact: true }).waitFor();
    await workStatus.waitFor({ state: "detached" });
  },
);

test(
  "a named moment filters work in place while reasoning advances and the turn finishes",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&reading-work&reading-live`,
      );
      const picker = page.getByTestId("conversation-moment-picker");
      const latest = page.getByTestId("conversation-moment-latest");
      const history = page.locator("button[data-history-open]").first();
      const selected = page.getByTestId("conversation-selected-moment");
      const baseline = selected.getByText("Checking the baseline before the release.", {
        exact: true,
      });
      const preview = page.getByTestId("conversation-live-work-status");
      const command = /node scripts\/verify-release\.mjs --tag/;
      await preview.getByText(command).waitFor();
      const [triggerBox, pickerBox] = await Promise.all([
        history.boundingBox(),
        picker.boundingBox(),
      ]);
      assert.ok(
        triggerBox &&
          pickerBox &&
          Math.abs(triggerBox.y + triggerBox.height / 2 - (pickerBox.y + pickerBox.height / 2)) < 4,
        JSON.stringify({ triggerBox, pickerBox }),
      );
      async function selectBaseline() {
        await picker.click();
        await page.getByRole("menuitemradio", { name: /Verify release baseline/ }).click();
        await baseline.waitFor();
        assert.equal(await page.getByText(command).count(), 0);
      }
      await selectBaseline();
      await page.evaluate(() => window.__thinkReadingWork());
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      assert.doesNotMatch((await latest.getAttribute("aria-label")) ?? "", /有新进展/);
      assert.doesNotMatch(await selected.innerText(), /思考|推理/);
      assert.equal(await baseline.isVisible(), true);
      assert.equal(await preview.count(), 0);
      await latest.click();
      await preview.getByText(/思考/).waitFor();
      assert.equal(await preview.getByText(command).count(), 0);
      await selectBaseline();
      await page.evaluate(() => window.__advanceReadingWork());
      await page.evaluate(() => window.__finishReadingWork());
      await page.getByText("Live verification finished.", { exact: true }).waitFor();
      assert.equal(await baseline.isVisible(), true);
      await page.getByRole("button", { name: /回到最新 · 有新进展/ }).waitFor();
      assert.ok(await latest.getByTestId("conversation-moment-new-activity").isVisible());
      await latest.click();
      await preview.waitFor({ state: "detached" });
      await picker.click();
      await page.getByRole("menuitemradio", { name: /Verify published tag/ }).click();
      // 推理行不再隔开两条命令，它们会沿用正常的终端分组。
      await selected.getByText(/2 个命令/).click();
      await selected
        .getByText(/node scripts\/verify-release\.mjs --mirror/)
        .first()
        .waitFor();
      assert.equal(await baseline.count(), 0);
      await page.close();
    }
  },
);

test("sidebar rows omit stored excerpts", { timeout: 120000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
  await page.goto(`http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?sidebar`, {
    waitUntil: "commit",
  });
  await page.getByTestId("sidebar-row-grouped").waitFor();
  await page.getByTestId("sidebar-row-default").waitFor();
  assert.equal(await page.getByText(/Legacy body from the sidebar fixture/).count(), 0);
});

test(
  "a historical edit deferred for directory rules explains the skipped attempt",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&reading-work&rules-deferred`,
    );
    const history = page.locator("button[data-history-open]").first();
    await history.getByText(/Read back tag/).waitFor();
    assert.doesNotMatch(await history.textContent(), /工作记录有异常详情/);
    await history.click();
    await page.getByRole("button", { name: "Verify release baseline", exact: true }).click();
    const attempt = page.locator('[data-tool-call-id="deferred-edit"]');
    await attempt.getByText("已加载目录规则，本次操作未执行", { exact: true }).waitFor();
    assert.doesNotMatch(await attempt.innerText(), /执行失败/);
    await attempt.getByRole("button").first().click();
    await attempt
      .getByText(/fixture\.md/)
      .first()
      .waitFor();
  },
);
