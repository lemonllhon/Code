import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

for (const width of [1280, 390])
  test(
    `SR-11 independent / child retry views stay isolated (${width}px)`,
    { timeout: 90000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(8000);
      page.setDefaultNavigationTimeout(30000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?retrySessions`,
      );
      const view = page.getByTestId("view-session");
      const retry = page.locator('[data-lcode-chat-loading-slot="true"]');
      await retry.getByText("服务不可达 · 5/10", { exact: true }).waitFor();
      for (const [session, attempt] of [
        ["independent", 7],
        ["child", 9],
        ["parent", 5],
      ]) {
        await page.getByTestId(`view-${session}`).click();
        await view.getByText(session, { exact: true }).waitFor();
        await retry.getByText(`服务不可达 · ${attempt}/10`, { exact: true }).waitFor();
      }
      await page.evaluate(() => globalThis.__retrySessions.update("child", null));
      await retry.getByText("服务不可达 · 5/10", { exact: true }).waitFor();
      await page.getByTestId("view-child").click();
      await view.getByText("child", { exact: true }).waitFor();
      await page.getByText(/工作中/).waitFor();
      await retry.waitFor({ state: "detached" });
      await page.evaluate(() => globalThis.__retrySessions.update("independent", 8));
      await page.getByTestId("view-independent").click();
      await retry.getByText("服务不可达 · 8/10", { exact: true }).waitFor();
      // 首次连接失败就应有原因，不能被通用的第三次重试显示门吞掉。
      await page.evaluate(() => globalThis.__retrySessions.update("independent", 1));
      await retry.getByText("服务不可达 · 1/10", { exact: true }).waitFor();
      await page.evaluate(() =>
        globalThis.__retrySessions.update("independent", 1, "fault.network.desktopModelEgress"),
      );
      await retry.getByText("桌面模型连接不可达 · 1/10", { exact: true }).waitFor();
      for (const [reason, label] of [
        ["fault.runtime.routeCooling", "等待连接恢复"],
        ["fault.runtime.routingUnavailable", "连接暂不可用"],
        ["fault.provider.rateLimited", "供应商限流"],
      ]) {
        await page.evaluate(
          (code) => globalThis.__retrySessions.update("independent", 1, code),
          reason,
        );
        await retry.getByText(`${label} · 1/10`, { exact: true }).waitFor();
      }
      await page.evaluate(() =>
        globalThis.__retrySessions.update("independent", 2, "fault.network.timeout"),
      );
      await page.getByText(/工作中/).waitFor();
      await retry.waitFor({ state: "detached" });
      await page.evaluate(() =>
        globalThis.__retrySessions.update("independent", 3, "fault.network.timeout"),
      );
      await retry.getByText("正在重试模型请求... 3/10", { exact: true }).waitFor();
      assert.equal(
        await page.evaluate(() => globalThis.__retrySessions.subscriptions()),
        3,
        "view changes must not resubscribe or send another model request",
      );
      assert.deepEqual(errors, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    },
  );

test(
  "online recovery displays output and accepts the next delta while the turn is running",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390])
      await t.test(`${width}px`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 850 } });
        page.setDefaultTimeout(8000);
        page.setDefaultNavigationTimeout(30000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?retrySessions`,
          );
          const loading = page.locator('[data-lcode-chat-loading-slot="true"]');
          const view = page.getByTestId("view-session");
          await page.getByTestId("view-child").click();
          await view.getByText("child", { exact: true }).waitFor();
          await page.evaluate(() => globalThis.__retrySessions.update("child", null));
          await page.getByText(/工作中/).waitFor();
          await loading.waitFor({ state: "detached" });
          await page.waitForFunction(() => !document.body.textContent.includes("服务不可达"));
          assert.equal(await page.getByText("Recovered child output").count(), 0);
          await page.evaluate(() => globalThis.__retrySessions.reportGap("child"));
          const recoveryError = page.getByText("fault.history.incompleteProjection", {
            exact: true,
          });
          await recoveryError.waitFor();
          await page.evaluate(() => globalThis.__retrySessions.recoverOutput("child"));
          await page.getByText("Recovered child output", { exact: true }).waitFor();
          await recoveryError.waitFor({ state: "detached" });
          await page.getByText(/工作中/).waitFor();
          const outputRow = await page.locator('[data-row-id="3"]').elementHandle();
          await page.evaluate(() => globalThis.__retrySessions.appendOutput("child", " continues"));
          await page.getByText("Recovered child output continues", { exact: true }).waitFor();
          await page.getByText(/工作中/).waitFor();
          assert.equal(await outputRow.evaluate((element) => element.isConnected), true);
          await page.getByTestId("view-independent").click();
          await view.getByText("independent", { exact: true }).waitFor();
          assert.equal(await page.getByText("Recovered child output continues").count(), 0);
          assert.equal(await page.evaluate(() => globalThis.__retrySessions.subscriptions()), 3);
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
  },
);
