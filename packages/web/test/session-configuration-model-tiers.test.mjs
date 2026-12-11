import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "default-only models show localized tiers in global and project configuration",
  { timeout: 60_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    t.after(() => page.close());
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/session-configuration.html`);
    const choose = async (id, label) => {
      await page.getByTestId(`configuration-${id}`).click();
      await page.getByRole("option", { name: label, exact: true }).click();
      await page.locator('[data-slot="select-content"]').waitFor({ state: "detached" });
    };
    await choose("provider", "OAuth Provider · OAuth");
    await choose("model", "oauth-default-only");
    for (const scope of ["global", "project"]) {
      if (scope === "project") await choose("project", "Project One");
      for (const option of ["reasoning", "speed"]) {
        const trigger = page.getByTestId(`configuration-${option}`);
        await trigger.click();
        await page.getByRole("option", { name: "默认", exact: true }).waitFor();
        assert.equal((await trigger.textContent()).trim(), "默认");
        assert.deepEqual(await page.getByRole("option").allTextContents(), ["默认"]);
        await page.keyboard.press("Escape");
        await page.locator('[data-slot="select-content"]').waitFor({ state: "detached" });
      }
    }
  },
);
