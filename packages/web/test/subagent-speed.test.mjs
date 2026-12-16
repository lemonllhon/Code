import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

for (const width of [1280, 390]) {
  test(
    `subagent edits retain independent speed; choosing a new model retains inheritance (${width})`,
    { timeout: 90_000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/subagent-speed.html`);
      const roles = page.getByTestId("role-exception-agent-select");
      await roles.click();
      await page.getByRole("option", { name: /fixture-agent/u }).click();
      await page.getByRole("button", { name: /Manage plans|管理方案/ }).click();
      await page
        .getByRole("button", { name: /New plan|新建方案/ })
        .first()
        .waitFor();
      await page.getByRole("button", { name: /Back to subagents|返回子智能体/ }).click();
      assert.match(await roles.innerText(), /fixture-agent/u);
      const row = (name) => page.getByTestId(`subagent-row-${name}`);
      // 存在自定义角色时默认落在「自定义」选项卡；切至「内置角色」测试内置模型速度保留
      await page.getByTestId("subagents-tab-builtIn").click();
      await row("general-purpose").getByTestId("chat-thought-level-select-trigger").click();
      await page.getByTestId("chat-thought-level-select-item-low").click();
      await page.waitForFunction(() => window.__subagentSpeedFixture.saves.length === 1);
      assert.deepEqual(await page.evaluate(() => window.__subagentSpeedFixture.saves[0].options), {
        reasoningLevel: "low",
        speed: "priority",
      });
      await page.getByTestId("subagents-tab-custom").click();
      await row("fixture-agent").click();
      const dialog = page.getByTestId("subagent-editor-dialog");
      await dialog.waitFor({ state: "visible" });
      const form = dialog.locator("form");
      await form.locator("textarea").last().fill("Updated fixture instructions");
      await form.getByRole("button", { name: /^(Save|保存)$/ }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(
        await page.evaluate(
          () => window.__subagentSpeedFixture.agents[1].modelSelection.options.speed,
        ),
        "priority",
      );
      await row("fixture-agent").click();
      await dialog.waitFor({ state: "visible" });
      assert.equal(await form.getByText("LSP", { exact: true }).count(), 1);
      assert.equal(await form.getByText("NotebookEdit", { exact: true }).count(), 1);
      await form.getByTestId("chat-model-select-trigger").click();
      if (width === 1280) await page.locator('[data-model-provider-key][role="menuitem"]').hover();
      await page.getByText("second-model", { exact: true }).click();
      await form.getByRole("button", { name: /^(Save|保存)$/ }).click();
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(
        await page.evaluate(() => window.__subagentSpeedFixture.agents[1].modelSelection),
        { providerId: "fixture", modelId: "second-model", options: { reasoningLevel: "high" } },
      );

      await page.getByTestId("subagents-tab-workflow").click();
      await page.getByTestId("workflow-role-model-trigger-review").click();
      if (width === 1280) await page.locator('[data-model-provider-key][role="menuitem"]').hover();
      await page.getByTestId("chat-model-select-item-custom:fixture:second-model").click();
      await page.waitForFunction(() => Boolean(window.__subagentSpeedFixture.roleOverrides.review));
      assert.deepEqual(
        await page.evaluate(() => window.__subagentSpeedFixture.roleOverrides.review),
        { providerId: "fixture", modelId: "second-model", options: { reasoningLevel: "high" } },
      );
      assert.equal(
        await page.getByTestId("chat-model-speed-trigger").count(),
        0,
        "no additional subagent speed configuration",
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      assert.deepEqual(errors, []);
    },
  );
}
