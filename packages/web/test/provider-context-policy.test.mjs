import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

for (const english of [false, true]) {
  test(
    `context settings expose observed capacity limits: ${english ? "mobile English" : "desktop Chinese"}`,
    { timeout: 180000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({
        viewport: { width: english ? 390 : 1280, height: 1000 },
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/provider-management.html?contextClamped&locale=${english ? "en-US" : "zh-CN"}&theme=${english ? "zai-light" : "zai-dark"}`,
      );
      const management = page.getByTestId("provider-management");
      await management
        .getByRole("tab", { name: english ? "Context & privacy" : "上下文与隐私", exact: true })
        .click();
      const section = management.getByTestId("provider-policy-context");
      await section
        .getByText(english ? "Registered model capacity" : "模型登记容量", { exact: true })
        .waitFor();
      const limit = section.getByTestId("context-capacity-limit");
      await limit.waitFor();
      assert.match(await limit.innerText(), english ? /model capacity/i : /模型容量/u);
      for (const value of ["272,000", "200,000", "166,000"])
        assert.ok((await section.innerText()).includes(value));
      await limit.scrollIntoViewIfNeeded();
      await mkdir(".tmp/provider-context-policy", { recursive: true });
      await page.screenshot({
        path: `.tmp/provider-context-policy/${english ? "mobile-en" : "desktop-zh"}.png`,
      });
      await section
        .getByRole("button", {
          name: english ? "Customize this provider" : "自定义此供应商",
          exact: true,
        })
        .click();
      const editor = section.getByTestId("provider-policy-editor");
      await editor
        .getByRole("combobox", { name: english ? "Working budget" : "工作预算", exact: true })
        .click();
      await page
        .getByRole("option", { name: english ? "Custom tokens" : "自定义 Token", exact: true })
        .click();
      await editor
        .getByRole("textbox", { name: english ? "Target tokens" : "目标 Token", exact: true })
        .fill("272000");
      await editor
        .getByRole("button", { name: english ? "Save settings" : "保存设置", exact: true })
        .click();
      const providerId = await management.getAttribute("data-provider-id");
      await page.waitForFunction(
        (id) =>
          window.__providerManagement.settings().providerExecutionPolicy?.providers?.[id]?.context
            ?.targetTokens === 272000,
        providerId,
      );
      await page.reload();
      await management
        .getByRole("tab", { name: english ? "Context & privacy" : "上下文与隐私", exact: true })
        .click();
      await section
        .getByRole("textbox", { name: english ? "Target tokens" : "目标 Token", exact: true })
        .waitFor();
      assert.equal(
        await section
          .getByRole("textbox", { name: english ? "Target tokens" : "目标 Token", exact: true })
          .inputValue(),
        "272000",
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
    },
  );
}
