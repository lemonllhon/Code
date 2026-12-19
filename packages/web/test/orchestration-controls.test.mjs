import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

for (const width of [390, 1280])
  test(
    "orchestration draft import, proposal execute, live progress and segmented controls at " +
      width,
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

      // 1. AI 提案卡支持导入、从步骤起草以及「确认并立即执行」
      const proposal = el("orchestration-proposal-card");
      await proposal.waitFor();
      assert.match(await page.locator("main").innerText(), /backup/);
      await proposal.getByTestId("execute-assignments").click();
      assert.equal(await el("record").textContent(), "execute:api,review");
      await proposal.getByTestId("import-assignments").click();
      assert.equal(await el("record").textContent(), "api,review");
      await proposal.getByTestId("continue-review").click();
      assert.equal(await el("record").textContent(), "review");

      // 2. 已提交计划卡实时展示步骤进度状态徽标
      const liveCard = el("orchestration-plan-card");
      await liveCard.waitFor();
      await liveCard.getByTestId("orchestration-task-status-failed").waitFor();

      if (width === 1280) {
        await mkdir(".artifacts/orchestration-redesign", { recursive: true });
        await page.screenshot({
          path: ".artifacts/orchestration-redesign/controls-and-progress-1280.png",
        });
      }

      // 3. 失败恢复弹窗支持换模重试与一键「起草剩余步骤」
      await el("control-failed").click();
      await el("draft-remaining-steps").waitFor();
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

      // 4. 运行中管理弹窗采用独立三模式标签页，消除按钮互斥禁用
      await el("control-running").click();
      await page.getByRole("textbox").fill("check tests");
      await el("apply-supplement").click();
      assert.equal((await receipt()).action, "supplement");

      await el("control-running").click();
      await el("recovery-mode-switch").click();
      await el("recovery-model").click();
      if (width > 700) await page.locator('[data-model-provider-key][role="menuitem"]').hover();
      await el("chat-model-select-item-custom:fixture:second-model").click();
      await el("apply-switch").click();
      assert.equal((await receipt()).action, "switch");

      await el("control-running").click();
      await el("recovery-mode-stop").click();
      await el("apply-stop").click();
      assert.equal((await receipt()).action, "stop");

      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
        false,
      );
      assert.deepEqual(errors, []);
    },
  );
