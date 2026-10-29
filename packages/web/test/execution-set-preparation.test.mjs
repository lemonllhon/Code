import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "collaboration preparation exposes persisted per-repository logs without replaying setup",
  { timeout: 120000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const errors = [];
    t.after(() => {
      if (errors.length) t.diagnostic(`${errors.join("\n")}\n${diagnostics().slice(-2000)}`);
    });
    await mkdir(".artifacts/execution-set-preparation", { recursive: true });
    for (const mobile of [false, true]) {
      const context = await browser.newContext({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
        ...(mobile ? { isMobile: true, hasTouch: true } : {}),
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/execution-set-preparation.html${mobile ? "?english&remote" : ""}`,
      );
      const card = page.getByTestId("draft-execution-set-preparation");
      await card.getByText(/0\/2/).waitFor();
      assert.equal(await page.evaluate(() => globalThis.__executionSetPreparation.calls.length), 0);
      const trigger = card.getByRole("button", {
        name: mobile ? "Preparation logs" : "准备日志",
        exact: true,
      });
      await trigger.focus();
      await page.keyboard.press("Enter");
      const details = card.getByTestId("execution-set-preparation-details");
      await details.getByText(/npm error code ERESOLVE/).waitFor();
      assert.match(
        await details.innerText(),
        mobile ? /remote dependency conflict/ : /local dependency conflict/,
      );
      await details
        .getByText(mobile ? "Worktree not created yet" : "尚未创建工作树", { exact: true })
        .waitFor();
      await details
        .getByText(
          mobile
            ? "The log is long. Only its most recent content is shown."
            : "日志较长，仅显示最近的内容。",
          { exact: true },
        )
        .waitFor();
      const requests = await page.evaluate(() => globalThis.__executionSetPreparation.calls);
      assert.equal(requests.length, 1);
      assert.equal(Boolean(requests[0].params.workspaceIdentity), mobile);
      await page.evaluate(() => {
        globalThis.__executionSetPreparation.failRead = true;
      });
      const refresh = details.getByRole("button", {
        name: mobile ? "Refresh status" : "刷新状态",
        exact: true,
      });
      await refresh.click();
      await details.getByRole("alert").filter({ hasText: "Fixture Host disconnected" }).waitFor();
      await page.evaluate(() => {
        globalThis.__executionSetPreparation.failRead = false;
      });
      await refresh.click();
      await details.getByText(/npm error code ERESOLVE/).waitFor();
      await page.evaluate(
        (index) => globalThis.__executionSetPreparation.publish(index),
        mobile ? 1 : 0,
      );
      await details.getByText(/updated preparation output/).waitFor();
      assert.equal(
        await page.evaluate(() => globalThis.__executionSetPreparation.retryRevision()),
        0,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.classList.contains("dark")),
        !mobile,
      );
      await page.screenshot({
        path: `.artifacts/execution-set-preparation/${mobile ? "mobile-en" : "desktop-zh"}.png`,
        fullPage: true,
      });
      await trigger.click();
      await details.waitFor({ state: "detached" });
      const count = await page.evaluate(() => globalThis.__executionSetPreparation.calls.length);
      await page.evaluate(
        (index) => globalThis.__executionSetPreparation.publish(index),
        mobile ? 1 : 0,
      );
      assert.equal(
        await page.evaluate(() => globalThis.__executionSetPreparation.calls.length),
        count,
      );
      await context.close();
    }
    assert.deepEqual(errors, []);
  },
);

test(
  "late preparation reads cannot replace another workspace identity",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/execution-set-preparation.html`);
    const card = page.getByTestId("draft-execution-set-preparation");
    await card.getByText(/0\/2/).waitFor();
    await page.evaluate(() => {
      globalThis.__executionSetPreparation.holdNext = true;
    });
    await card.getByRole("button", { name: "准备日志", exact: true }).click();
    await page.waitForFunction(() => globalThis.__executionSetPreparation.calls.length === 1);
    await page.getByRole("button", { name: "Switch scope", exact: true }).click();
    const next = card.getByRole("button", { name: "准备日志", exact: true });
    await next.waitFor();
    if ((await next.getAttribute("aria-expanded")) === "false") await next.click();
    await card.getByText(/remote dependency conflict/).waitFor();
    await page.evaluate(() => globalThis.__executionSetPreparation.release());
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await card.getByText(/local dependency conflict/).count(), 0);
    assert.match(
      await card.getByTestId("execution-set-preparation-details").innerText(),
      /remote dependency conflict/,
    );
  },
);
