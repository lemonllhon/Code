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
      assert.match(
        await page.getByTestId("workflow-permission-subagent-model").innerText(),
        /priority/,
      );
      assert.match(await page.locator("[data-workflow-saved-args]").innerText(), /review only/);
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

      // A failed run can be amended for one actor, keeping other approved settings intact.
      await popover.waitFor({ state: "detached" });
      await page.getByTestId("open-run-settings").click();
      await popover.getByTestId("workflow-actor-model-actor#2@1").click();
      if (width === 1280) await page.locator('[data-model-provider-key][role="menuitem"]').hover();
      await page.getByTestId("chat-model-select-item-custom:fixture:second-model").click();
      await popover.getByTestId("workflow-run-settings-actor-impact").waitFor();
      const actorRow = popover.getByTestId("workflow-actor-row-actor#2@1");
      await actorRow.getByTestId("chat-thought-level-select-trigger").click();
      await page.getByTestId("chat-thought-level-select-item-low").click();
      await actorRow.getByTestId("chat-model-speed-trigger").click();
      await page.getByTestId("chat-model-speed-priority").click();
      await popover.getByTestId("workflow-run-settings-apply").click();
      await page.waitForFunction(
        () => window.__workflowRoutingFixture.appliedSettings.length === 2,
      );
      const overrides = await page.evaluate(
        () => window.__workflowRoutingFixture.appliedSettings[1].actorModelOverrides,
      );
      assert.equal(overrides.length, 2);
      assert.equal(overrides[0].siteId, "actor#1");
      assert.deepEqual(overrides[1], {
        siteId: "actor#2",
        ordinal: 1,
        selection: {
          providerId: "fixture",
          modelId: "second-model",
          options: { reasoningLevel: "low", speed: "priority" },
        },
      });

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
