import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("占用分支可选择整个就绪工作集，关掉复用后保留各仓库基线", { timeout: 90_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(10_000);
  await page.goto(
    "http://127.0.0.1:" + port + "/test/fixtures/sidebar-organization.html?bases&branch-set-reuse",
    { timeout: 45_000 },
  );
  const draft = page.getByTestId("draft-execution-controls");
  const mode = draft.getByTestId("draft-execution-mode");
  await mode.click();
  await page.getByRole("option", { name: "独立工作树", exact: true }).click();
  await draft.getByTestId("collaboration-base-trigger").click();
  const repositories = page.getByTestId("collaboration-base-repository");
  assert.equal(await repositories.count(), 2);
  const picker = page.getByTestId("worktree-base-picker");
  await repositories.nth(1).getByTestId("worktree-base-trigger").click();
  await picker.getByText("backend-base", { exact: true }).click();
  await repositories.first().getByTestId("worktree-base-trigger").click();
  await picker.getByText("lcode/111111", { exact: true }).click();

  const output = page.getByTestId("reuse-selection");
  const selection = async () => JSON.parse(await output.textContent());
  const reuse = picker.getByRole("switch", { name: "沿用现有工作集" });
  await reuse.waitFor();
  assert.equal(await reuse.getAttribute("aria-checked"), "false");
  assert.equal((await selection()).executionSetId, undefined);
  await reuse.click();
  await mode.getByText("工作集", { exact: true }).waitFor();
  const reused = await selection();
  assert.equal(reused.executionSetId, "a".repeat(32));
  assert.equal(reused.existingBinding, undefined);
  assert.deepEqual(reused.baseRefs, { "legacy-0": "lcode/111111", "legacy-1": "backend-base" });
  assert.equal(await reuse.getAttribute("aria-checked"), "true");

  await reuse.click();
  await mode.getByText("独立工作树", { exact: true }).waitFor();
  const reopened = await selection();
  assert.equal(reopened.executionSetId, undefined);
  assert.deepEqual(reopened.baseRefs, reused.baseRefs);
  assert.equal(await reuse.getAttribute("aria-checked"), "false");
  const calls = await page.evaluate(() => globalThis.__sidebarOrganization.calls);
  assert.ok(
    calls.some(
      ({ method, params }) =>
        method === "localSetBindings" &&
        params.workspacePath === "/fixture/repo" &&
        params.executionSetId === "a".repeat(32),
    ),
  );
  assert.equal(
    calls.some(({ method }) =>
      ["attach", "prepare", "switchBranch", "createBranch"].includes(method),
    ),
    false,
  );
});
