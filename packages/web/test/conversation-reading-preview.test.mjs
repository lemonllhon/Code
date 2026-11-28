import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const exitDetail = /此前步骤「Main worktree regression」中，fixture check 返回退出码 1/;

test(
  "a saved excerpt is readable before READY and gives way to the original conversation",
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
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&reading-preview`,
      );
      await page.getByText("Indexed fixture message", { exact: true }).waitFor();
      const bubble = page.locator('[data-v4-user-input-bubble="true"]');
      assert.equal(
        await bubble.getByText("Last saved question", { exact: true }).isVisible(),
        true,
      );
      assert.equal(await page.getByText(/正在同步会话/).count(), 0);
      assert.equal(await page.getByText("Saved session message", { exact: true }).count(), 0);
      assert.equal(await page.evaluate(() => window.__ownerRecovery.commands.length), 0);
      const editor = page.getByTestId("v4-composer-input");
      await editor.fill("Unsent draft during recovery");
      await editor.press("Enter");
      assert.equal((await editor.innerText()).trim(), "Unsent draft during recovery");
      assert.equal(await page.evaluate(() => window.__ownerRecovery.commands.length), 0);
      assert.equal(await page.evaluate(() => window.__readingOpenResults.length), 0);
      await page.evaluate(() => window.__openReadingGate());
      await page.getByText("Saved session message", { exact: true }).waitFor();
      assert.equal(await page.getByText("Indexed fixture message", { exact: true }).count(), 0);
      assert.equal((await editor.innerText()).trim(), "Unsent draft during recovery");
      await page.waitForFunction(() =>
        window.__readingOpenResults.some(
          (p) =>
            p.status === "success" &&
            Number.isFinite(p.indexed_excerpt_paint_ms) &&
            p.indexed_excerpt_paint_ms <= p.total_ms,
        ),
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);

test(
  "switching away discards a late index read for the previous session",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    await page.addInitScript(() => {
      window.__readingGate = new Promise(() => {});
      window.__firstExcerptGate = new Promise((resolve) => {
        window.__resolveFirstExcerpt = resolve;
      });
    });
    await page.goto(
      "http://127.0.0.1:" +
        port +
        "/test/fixtures/conversation-send.html?owner-recovery&reading-preview&reading-switch",
    );
    await page.waitForFunction(() => window.__firstExcerptStarted);
    await page.getByRole("button", { name: "Switch saved session" }).click();
    await page.getByText("Second session only", { exact: true }).waitFor();
    await page.evaluate(async () => {
      window.__resolveFirstExcerpt();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.equal(await page.getByText("Indexed fixture message", { exact: true }).count(), 0);
    assert.equal(await page.getByText("Second session only", { exact: true }).isVisible(), true);
  },
);

test(
  "long work collapses into traceable phases and leaves the final reply visible",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.goto(
      "http://127.0.0.1:" +
        port +
        "/test/fixtures/conversation-send.html?owner-recovery&reading-work",
    );
    await page.getByText("Release verification finished.", { exact: true }).waitFor();
    const history = page.locator("button[data-history-open]").first();
    assert.equal(await history.getAttribute("data-history-open"), "false");
    await history.click();
    const phase = page.getByRole("button", { name: "Verify release baseline", exact: true });
    await phase.click();
    await page.getByText("Checking the baseline before the release.", { exact: true }).waitFor();
    await phase.click();
    assert.equal(
      await page.getByText("Checking the baseline before the release.", { exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByText("Release verification finished.", { exact: true }).isVisible(),
      true,
    );
    await page.goto(
      "http://127.0.0.1:" +
        port +
        "/test/fixtures/conversation-send.html?owner-recovery&reading-work&reading-live",
    );
    const live = page.locator("button[data-history-open]").first();
    await live.getByText(/Read back tag/).waitFor();
    assert.doesNotMatch(await live.innerText(), /Main worktree regression|退出码/);
    await live.hover();
    const hint = page.getByRole("tooltip");
    await hint.waitFor();
    assert.match(await hint.innerText(), exitDetail);
    await page.keyboard.press("Escape");
    await hint.waitFor({ state: "detached" });
    await page.mouse.move(0, 0);
    await live.focus();
    await hint.waitFor();
    await page.keyboard.press("Escape");
    await page.getByText("Checking the baseline before the release.", { exact: true }).waitFor();
    assert.equal(await live.getAttribute("data-history-open"), "false");
    await live.click();
    await page.getByRole("button", { name: "Verify release baseline", exact: true }).click();
    await page.evaluate(() => window.__advanceReadingWork());
    await live.getByText(/Verify release mirror/).waitFor();
    assert.equal(await live.getAttribute("data-history-open"), "true");
    assert.equal(
      await page
        .getByRole("button", { name: "Verify release baseline", exact: true })
        .getAttribute("aria-expanded"),
      "true",
    );
    await page
      .getByText(/此前操作「Main worktree regression」执行失败/)
      .first()
      .waitFor();
  },
);

test(
  "legacy mixed text stays out of the opening pane and sidebar rows",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
    await page.addInitScript(() => {
      window.__readingGate = new Promise((resolve) => {
        window.__openReadingGate = resolve;
      });
    });
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&reading-preview&legacy-excerpt`,
    );
    await page.waitForFunction(() => window.__readingIndexDelivered === true);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await page.getByTestId("reading-placeholder").waitFor();
    assert.equal(await page.getByText("Indexed fixture message").count(), 0);
    await page.evaluate(() => window.__openReadingGate());
    await page.getByText("Saved session message", { exact: true }).waitFor();
    await page.waitForFunction(() =>
      window.__readingOpenResults.some((p) => p.status === "success"),
    );
    assert.ok(
      await page.evaluate(() =>
        window.__readingOpenResults.every((p) => p.indexed_excerpt_paint_ms == null),
      ),
    );
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&reading-work`,
    );
    const history = page.locator("button[data-history-open]").first();
    await history.tap();
    await page.getByText(exitDetail).first().waitFor();
    await history.tap();
    assert.equal(await page.getByText(exitDetail).count(), 0);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/worktree-ui.html?sidebar`);
    await page.getByTestId("sidebar-row-grouped").waitFor();
    await page.getByTestId("sidebar-row-default").waitFor();
    assert.equal(await page.getByText(/Legacy body from the sidebar fixture/).count(), 0);
  },
);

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
