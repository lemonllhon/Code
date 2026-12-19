import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

for (const width of [390, 1280])
  test(
    "orchestration draft import, handover and scoped controls at " + width,
    { timeout: 90000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (e) => {
        errors.push(e.message);
        t.diagnostic(e.message);
      });
      page.setDefaultTimeout(16000);
      await page.goto("http://127.0.0.1:" + port + "/test/fixtures/orchestration-controls.html");
      const el = (id) => page.getByTestId(id);
      await el("import-assignments").waitFor();
      assert.match(await page.locator("main").innerText(), /backup/);
      await el("import-assignments").click();
      assert.equal(await el("record").textContent(), "api,review");
      await el("continue-review").click();
      assert.equal(await el("record").textContent(), "review");
      await el("control-failed").click();
      await el("recovery-model").click();
      if (width > 700) await page.locator('[data-model-provider-key][role="menuitem"]').hover();
      await el("chat-model-select-item-custom:fixture:second-model").click();
      await page.getByRole("textbox").fill("inspect edits");
      await el("apply-retry").click();
      const receipt = async () => JSON.parse(await el("record").textContent());
      assert.deepEqual(await receipt(), {
        agentId: "failed",
        action: "retry",
        childSessionId: "child",
        expectedAttempt: "life",
        selection: {
          providerId: "fixture",
          modelId: "second-model",
          options: { reasoningLevel: "high", speed: "default" },
        },
        message: "inspect edits",
      });
      await el("control-running").click();
      await page.getByRole("textbox").fill("check tests");
      await el("apply-supplement").click();
      assert.equal((await receipt()).action, "supplement");
      await el("control-running").click();
      await el("recovery-model").click();
      if (width > 700) await page.locator('[data-model-provider-key][role="menuitem"]').hover();
      await el("chat-model-select-item-custom:fixture:second-model").click();
      await el("apply-switch").click();
      assert.equal((await receipt()).action, "switch");
      await el("control-running").click();
      await el("apply-stop").click();
      assert.equal((await receipt()).action, "stop");
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
        false,
      );
      assert.deepEqual(errors, []);
    },
  );
