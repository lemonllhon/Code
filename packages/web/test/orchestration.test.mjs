import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("task assignments in the conversation composer", { timeout: 180_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 320]) {
    await t.test(String(width), async () => {
      const page = await browser.newPage({
        viewport: { width, height: 780 },
        isMobile: width < 400,
        hasTouch: width < 400,
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(12000);
      const byId = (id) => page.getByTestId(id);
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?orchestration=1&modelEmphasis&existing${width < 400 ? "&english" : "&modelReadError"}`,
          { timeout: 60000 },
        );
        const editor = byId("v4-composer-input");
        const toggle = async () => {
          await page.locator('[data-composer-control="add"]').click();
          await byId("orchestration-toggle").click();
        };
        await editor.waitFor();
        assert.equal(await byId("orchestration-panel").count(), 0);
        await toggle();
        await byId("orchestration-panel").waitFor();
        if (width === 1280) {
          await byId("orchestration-add").click();
          await byId("orchestration-model-reload").click();
          await byId("orchestration-model-reload").waitFor({ state: "detached" });
          await page.keyboard.press("Escape");
          await page.getByRole("dialog").waitFor({ state: "detached" });
          await editor.fill("@Fixture");
          await page.getByText("gpt-6-luna", { exact: true }).first().click();
        } else {
          await editor.fill("@gpt-6-luna");
          await page.getByText("gpt-6-luna", { exact: true }).first().waitFor();
          await editor.press("Enter");
        }
        await byId("orchestration-task").fill("Build API");
        await byId("orchestration-role").click();
        await page.getByRole("option", { name: /backend/i }).click();
        await byId("orchestration-primary-reasoning").click();
        await page.getByRole("option").first().click();
        await byId("orchestration-primary-speed").click();
        await page.getByRole("option").last().click();
        await byId("orchestration-retries").click();
        await page.getByRole("option", { name: "2", exact: true }).click();
        await byId("orchestration-fallback-model").click();
        if (width === 1280)
          await page.locator('[data-model-provider-key][role="menuitem"]').hover();
        await byId("chat-model-select-item-custom:custom:gpt-6.1-sol").click();
        assert.ok(
          await page.getByRole("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
        await byId("orchestration-save").click();
        await byId("orchestration-collapse").click();
        await toggle();
        assert.equal(await byId("orchestration-panel").count(), 0);
        await editor.fill("Plain text");
        const send = byId("v4-composer-send");
        const readCall = async (index) => {
          await page.waitForFunction((n) => globalThis.__sendFixture.calls.length > n, index);
          return page.evaluate((n) => globalThis.__sendFixture.calls[n], index);
        };
        await send.click();
        assert.equal((await readCall(0)).options.submission.orchestration, undefined);
        await toggle();
        await editor.fill("/goal separate");
        await page.waitForFunction(
          () => document.querySelector('[data-testid="v4-composer-send"]')?.disabled,
        );
        await page.keyboard.press("Escape");
        await byId("orchestration-collapse").click();
        await editor.fill("Release");
        await page.evaluate(() => {
          globalThis.__sendFixture.fail = true;
        });
        await send.click();
        await page.getByText("fixture-send-failed", { exact: true }).waitFor();
        const first = await readCall(1);
        assert.equal(first.options.submission.modelSelection.modelId, "demo");
        const chosen = first.options.submission.orchestration.stages[0][0];
        assert.equal(chosen.selection.modelId, "gpt-6-luna");
        assert.equal(chosen.fallback.modelId, "gpt-6.1-sol");
        assert.equal(chosen.role, "backend");
        assert.equal(chosen.retries, 2);
        assert.equal(chosen.selection.options.reasoningLevel, "low");
        assert.equal(chosen.selection.options.speed, "fast");
        assert.equal(first.text, "Release");
        await page.evaluate(() => {
          globalThis.__sendFixture.fail = false;
        });
        await send.click();
        assert.deepEqual(
          (await readCall(2)).options.submission.orchestration,
          first.options.submission.orchestration,
        );
        await byId("orchestration-collapse").click();
        await byId("orchestration-row").waitFor({ state: "detached" });
        await editor.fill("Please plan this");
        await send.click();
        assert.deepEqual((await readCall(3)).options.submission.orchestration, {
          mode: "auto",
          stages: [],
        });
        const plan = {
          mode: "steps",
          stages: [[{ id: "spec", kind: "main", task: "Write requirements" }], [chosen]],
        };
        await page.evaluate(
          (plan) =>
            globalThis.__importPlan("```lcode-orchestration\n" + JSON.stringify(plan) + "\n```"),
          plan,
        );
        await byId("orchestration-row").nth(1).waitFor();
        await byId("orchestration-parallel").last().click();
        await byId("orchestration-task").fill("Build UI");
        await byId("orchestration-save").click();
        await byId("orchestration-workflow").click();
        await byId("orchestration-workflow-name").click();
        await page.getByRole("option", { name: "review-diff" }).click();
        await byId("orchestration-task").fill("Review");
        await byId("orchestration-save").click();
        assert.equal(await byId("orchestration-row").count(), 4);
        await send.click();
        const mixed = await readCall(4);
        const { stages } = mixed.options.submission.orchestration;
        assert.deepEqual(
          stages.map((group) => group.map((task) => task.kind)),
          [["main"], ["agent", "agent"], ["workflow"]],
        );
        assert.equal(stages[2][0].workflow.name, "review-diff");
        assert.equal(mixed.text, "1. Write requirements\n2. Build API\n3. Build UI\n4. Review");
        assert.deepEqual(errors, []);
      } catch (error) {
        assert.deepEqual(errors, []);
        throw error;
      } finally {
        await page.close();
      }
    });
  }
});
