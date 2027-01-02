import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

function recoveryCalls(page) {
  return page.evaluate(() => {
    const { commands, switches } = window.__ownerRecovery;
    return {
      sends: commands.filter((c) => c.type === "sendText").map((c) => c.payload.text),
      adoptions: commands.filter((c) => c.type === "adoptSourceCheckout").map((c) => c.sessionId),
      switches,
    };
  });
}

test(
  "工作树分支变化时展示恢复指引并保留草稿，仅手动重发且不切换源目录",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const english = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(12_000);
      page.setDefaultNavigationTimeout(35_000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&binding-changed${english ? "&english" : ""}`,
        );
        await page.getByText("Saved session message", { exact: true }).waitFor();
        const send = page.getByTestId("v4-composer-send");
        await send.click();
        const banner = page.locator("[data-error-code]");
        await banner.waitFor();
        assert.equal(
          await banner.getAttribute("data-error-code"),
          "guard.worktreeBinding.branch-changed",
        );
        const guidance = banner.getByText(english ? /registered branch/i : /切回登记的分支/);
        assert.ok(await guidance.evaluate((el) => el.scrollWidth <= el.clientWidth));
        assert.equal(await page.getByTestId("chat-error-switch-back-branch").count(), 0);
        assert.equal(await page.getByTestId("chat-error-adopt-source-checkout").count(), 0);
        assert.equal(await page.getByText(/重试恢复工作集|Retry workset recovery/).count(), 0);
        await banner.getByTestId("chat-error-details-button").press("Enter");
        const dialog = page.getByRole("dialog");
        await dialog.getByText(/expected task\/example, found feature\/new/).waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        assert.match(await page.getByTestId("v4-composer-input").innerText(), /Existing draft/u);
        assert.deepEqual(await recoveryCalls(page), {
          sends: ["Existing draft"],
          adoptions: [],
          switches: [],
        });
        await send.click();
        await banner.waitFor({ state: "detached" });
        assert.deepEqual(await recoveryCalls(page), {
          sends: ["Existing draft", "Existing draft"],
          adoptions: [],
          switches: [],
        });
        assert.deepEqual(errors, []);
      } catch (error) {
        throw new Error(
          `width=${width}: ${errors.join("\n")} ${(await page.locator("body").innerText()).slice(0, 500)}`,
          { cause: error },
        );
      } finally {
        await page.close();
      }
    }
  },
);

test(
  "冷恢复拒绝发送时显示检出差异，两种恢复都保留草稿并等用户重新发送",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const [width, adopt] of [
      [1280, false],
      [390, true],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(12_000);
      page.setDefaultNavigationTimeout(35_000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const calls = () => recoveryCalls(page);
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery&checkout-recovery`,
        );
        await page.getByText("Saved session message", { exact: true }).waitFor();
        const input = page.getByTestId("v4-composer-input");
        const send = page.getByTestId("v4-composer-send");
        const banner = page.locator("[data-error-code]");
        await send.click();
        await banner.waitFor();
        assert.equal(await banner.getAttribute("data-error-code"), "SOURCE_CHECKOUT_CHANGED");
        assert.match(await banner.innerText(), /从「feat\/login」切换为「main」/u);
        assert.match(await input.innerText(), /Existing draft/u);
        assert.deepEqual(await calls(), { sends: ["Existing draft"], adoptions: [], switches: [] });
        const action = banner.getByTestId(
          adopt ? "chat-error-adopt-source-checkout" : "chat-error-switch-back-branch",
        );
        await action.click();
        await banner.waitFor({ state: "detached" });
        assert.match(await input.innerText(), /Existing draft/u);
        const recovery = {
          adoptions: adopt ? ["owner-recovery-session"] : [],
          switches: adopt ? [] : ["feat/login"],
        };
        assert.deepEqual(await calls(), { sends: ["Existing draft"], ...recovery });
        await send.click();
        await page.waitForFunction(
          () => window.__ownerRecovery.commands.filter((c) => c.type === "sendText").length === 2,
        );
        assert.deepEqual(await calls(), {
          sends: ["Existing draft", "Existing draft"],
          ...recovery,
        });
        assert.deepEqual(errors, []);
      } catch (error) {
        throw new Error(
          `width=${width}: ${errors.join("\n")} ${(await page.locator("body").innerText()).slice(0, 500)}`,
          { cause: error },
        );
      } finally {
        await page.close();
      }
    }
  },
);
