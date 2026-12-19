import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "memory settings tabs order policy first, share stationary workspace bar, and support preview/governance jump",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const screenshots = fileURLToPath(
      new URL("../../../.lcode/component-quality/memory-settings/", import.meta.url),
    );
    await mkdir(screenshots, { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    t.after(async () => {
      assert.deepEqual(errors, [], diagnostics());
      await page.close();
    });

    await page.goto(`http://127.0.0.1:${port}/test/fixtures/memory-settings.html`);
    await page.getByTestId("settings-memory-count").waitFor();

    const tabIds = await page
      .locator('[role="tab"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")));
    assert.deepEqual(tabIds, [
      "settings-memory-tab-settings",
      "settings-memory-tab-library",
      "settings-memory-tab-governance",
    ]);

    const wsBarLibrary = await page.getByTestId("settings-memory-workspace-bar").boundingBox();
    await page
      .getByTestId("settings-memory-preview")
      .filter({ hasText: "Tier-0 built-ins run in lcode-execd." })
      .waitFor();
    await page.getByTestId("settings-memory-file-MEMORY.md").click();
    await page
      .getByTestId("settings-memory-preview")
      .filter({ hasText: "# Memory Index" })
      .waitFor();

    await page.getByTestId("settings-memory-filter-locked").click();
    assert.equal(await page.getByTestId("settings-memory-file-MEMORY.md").count(), 0);
    assert.equal(
      await page.getByTestId("settings-memory-file-agent-execution-environment.md").count(),
      1,
    );
    await page.getByTestId("settings-memory-filter-all").click();

    await page.getByTestId("settings-memory-tab-governance").click();
    await page.getByTestId("memory-governance-panel").waitFor();
    const wsBarGovernance = await page.getByTestId("settings-memory-workspace-bar").boundingBox();
    assert.ok(
      wsBarLibrary && wsBarGovernance && Math.abs(wsBarLibrary.y - wsBarGovernance.y) <= 1,
      "shared workspace bar stays stationary across library and governance tabs",
    );
    await page
      .locator(".space-y-6")
      .screenshot({ path: `${screenshots}/desktop-1280-zh-dark-governance.png` });
    await page.getByLabel("Theme", { exact: true }).selectOption("kraft");
    await page
      .locator(".space-y-6")
      .screenshot({ path: `${screenshots}/desktop-1280-zh-kraft-governance.png` });
    await page.getByLabel("Theme", { exact: true }).selectOption("zai-dark");

    await page.getByTestId("memory-top-file-agent-execution-environment.md").click();
    await page
      .getByTestId("settings-memory-preview")
      .filter({ hasText: "Tier-0 built-ins run in lcode-execd." })
      .waitFor();

    await page.getByTestId("settings-memory-tab-settings").click();
    await page.getByTestId("settings-memory-storage-location").waitFor();
    assert.equal(await page.getByTestId("settings-memory-workspace-bar").count(), 0);

    const obsSwitch = page.getByTestId("settings-memory-observation-switch");
    assert.equal(await obsSwitch.getAttribute("aria-checked"), "true");
    await obsSwitch.click();
    assert.equal(await obsSwitch.getAttribute("aria-checked"), "false");

    await page.getByTestId("settings-memory-tab-governance").click();
    await page.getByTestId("settings-memory-enable-observation").click();
    await page.getByTestId("settings-memory-enable-observation").waitFor({ state: "detached" });
  },
);
