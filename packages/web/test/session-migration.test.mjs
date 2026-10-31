import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "settings and onboarding migrate native history with independent multi-root source projects",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const url = `http://127.0.0.1:${port}/test/fixtures/session-migration.html`;
    const choose = async (name) => {
      await page.getByTestId("session-migration-source").click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    const scan = () => page.getByRole("button", { name: "扫描候选会话", exact: true }).click();
    const calls = () => page.evaluate(() => window.__sessionMigration.calls);
    await page.goto(url);
    await page.getByTestId("session-migration-source").click();
    assert.deepEqual(await page.getByRole("option").allTextContents(), ["Claude Code", "Codex"]);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator('input[type="file"]').count(), 0);
    await scan();
    await page.getByText("claude conversation", { exact: true }).waitFor();
    await choose("Codex");
    assert.equal(await page.getByText("claude conversation", { exact: true }).count(), 0);
    await scan();
    await page.getByText("codex front", { exact: true }).click();
    await page.getByRole("button", { name: "导入已选会话", exact: true }).click();
    await page.waitForFunction(() =>
      window.__sessionMigration.calls.some((c) => c.provider === "codex" && c.sessionIds),
    );
    assert.equal((await calls()).find((c) => c.provider === "codex").includeArchived, false);
    await page.getByRole("checkbox", { name: "包含归档会话" }).check();
    assert.equal(await page.getByText("codex front", { exact: true }).count(), 0);
    await scan();
    await page.getByText("codex front", { exact: true }).waitFor();
    assert.equal(
      (await calls()).filter((c) => c.provider === "codex" && !c.sessionIds).at(-1).includeArchived,
      true,
    );
    await choose("Claude Code");
    await choose("Codex");
    await page.evaluate(() => {
      window.__sessionMigration.hold = true;
    });
    await scan();
    assert.equal(await page.getByTestId("session-migration-source").isDisabled(), true);
    await page.getByRole("button", { name: "Change workspace", exact: true }).click();
    await page.evaluate(() => {
      window.__sessionMigration.hold = false;
      window.__sessionMigration.release();
    });
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="session-migration-source"]').disabled,
    );
    assert.equal(
      await page.getByText("codex front", { exact: true }).count(),
      0,
      "stale scan must not populate a new workspace",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await scan();
    await page.getByText("codex front", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    const artifacts = fileURLToPath(
      new URL("../../../.artifacts/session-migration/", import.meta.url),
    );
    await mkdir(artifacts, { recursive: true });
    await page.screenshot({ path: `${artifacts}/mobile.png`, fullPage: true });
    await page.goto(`${url}?onboarding&english&dark`);
    await choose("Codex");
    await page.getByRole("button", { name: "Scan sessions", exact: true }).click();
    await page.getByText("Fixture project", { exact: true }).click();
    await page.getByRole("button", { name: "Import onboarding selection", exact: true }).click();
    await page.waitForFunction(() =>
      window.__sessionMigration.calls.some((c) => c.provider === "codex" && c.sessionIds),
    );
    const onboardingImport = (await calls()).find((c) => c.provider === "codex" && c.sessionIds);
    assert.deepEqual(onboardingImport.sessionIds, ["codex-front", "codex-back"]);
    await page.getByTestId("migration-finished").waitFor();
    assert.equal(await page.getByTestId("migration-finished").textContent(), "2");
    assert.equal(await page.getByText("Other project", { exact: true }).count(), 1);
    assert.equal(await page.getByText("/fixture/back", { exact: true }).count(), 1);
    await page.getByTestId("session-migration-source").click();
    assert.deepEqual(await page.getByRole("option").allTextContents(), ["Claude Code", "Codex"]);
    await page.keyboard.press("Escape");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({ path: `${artifacts}/onboarding.png`, fullPage: true });
    await page.goto(`${url}?web`);
    assert.equal(await page.getByTestId("session-migration-source").isDisabled(), true);
    assert.deepEqual(errors, []);
  },
);
