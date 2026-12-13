import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

for (const width of [1280, 390]) {
  test(
    `workflow approval persona transparency, run override clearing, and saved workflow model launch work end-to-end (${width})`,
    { timeout: 90_000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => {
        errors.push(error.message);
        t.diagnostic(`pageerror: ${error.stack ?? error.message}`);
      });

      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/workflow-role-and-model-routing.html`,
      );

      // 1. Approval block displays static role, read-only, profile badges and baseline labels
      await page.getByTestId("workflow-actor-role-badge-actor#1").waitFor();
      assert.equal(await page.getByTestId("workflow-actor-readonly-badge-actor#1").count(), 1);
      assert.equal(
        await page.getByTestId("workflow-actor-profile-badge-actor#1").innerText(),
        "code-reviewer",
      );
      assert.match(
        await page.getByTestId("workflow-actor-model-actor#1").innerText(),
        /脚本 · fixture-model/,
      );
      assert.match(
        await page.getByTestId("workflow-actor-model-actor#2").innerText(),
        /继承（general-purpose）/,
      );

      // Override actor#1 model in approval block
      await page.getByTestId("workflow-actor-model-actor#1").click();
      if (width === 1280) await page.locator('[data-model-provider-key][role="menuitem"]').hover();
      await page.getByTestId("chat-model-select-item-custom:fixture:second-model").click();
      await page.waitForFunction(() => Boolean(window.__workflowRoutingFixture.modifiedInput));
      assert.deepEqual(
        await page.evaluate(
          () => window.__workflowRoutingFixture.modifiedInput.actor_model_overrides,
        ),
        [
          {
            siteId: "actor#1",
            selection: {
              providerId: "fixture",
              modelId: "second-model",
              options: { reasoningLevel: "high", speed: "default" },
            },
          },
        ],
      );

      // 2. Runtime settings popover displays active actor override notice and clears overrides
      await page.getByTestId("open-run-settings").click();
      const popover = page.getByTestId("workflow-run-settings-popover");
      await popover.waitFor();
      assert.match(
        await popover.getByTestId("workflow-run-settings-actor-overrides").innerText(),
        /1 个子代理存在单独模型覆盖/,
      );
      await popover.getByTestId("workflow-run-settings-clear-actor-overrides").click();
      await popover.getByTestId("workflow-run-settings-apply").click();
      await page.waitForFunction(
        () => window.__workflowRoutingFixture.appliedSettings.length === 1,
      );
      assert.deepEqual(
        await page.evaluate(() => window.__workflowRoutingFixture.appliedSettings[0]),
        { actorModelOverrides: null },
      );

      // 3. Saved workflow launch dialog allows selecting subagent default model
      await page.getByTestId("open-saved-launch").click();
      await page.getByTestId("saved-workflow-launch-model-trigger").click();
      if (width === 1280) await page.locator('[data-model-provider-key][role="menuitem"]').hover();
      await page.getByTestId("chat-model-select-item-custom:fixture:second-model").click();
      await page.getByTestId("workflow-launch-submit").click();
      await page.waitForFunction(
        () => window.__workflowRoutingFixture.launchedWorkflows.length === 1,
      );
      assert.deepEqual(
        await page.evaluate(
          () => window.__workflowRoutingFixture.launchedWorkflows[0].subagentSelection,
        ),
        {
          providerId: "fixture",
          modelId: "second-model",
          options: { reasoningLevel: "high", speed: "default" },
        },
      );

      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      assert.deepEqual(errors, []);
    },
  );
}
