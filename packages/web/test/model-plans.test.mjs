import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("model plans can be created and assigned to a project", { timeout: 120000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  try {
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?plans&english`);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const manage = button("Manage plans");
    const back = button("Back to subagents");
    const role = page.getByLabel("Role model exceptions");
    const project = page.getByLabel("Project model plan");
    const remove = button("Delete");
    await button("Go to subagents").click();
    await role.selectOption("tester");
    await manage.click();
    await button("New plan").click();
    await page.getByLabel("Plan name").fill("Mobile");
    await page.getByLabel("Deep", { exact: true }).selectOption({ index: 2 });
    await button("Save").click();
    await page.getByLabel("Global default").selectOption("new");
    await back.click();
    assert.equal(await role.inputValue(), "tester");
    await page.getByText("Global default · Mobile", { exact: true }).waitFor();
    await page.getByLabel("Follow plan", { exact: true }).selectOption("parent");
    await page.getByLabel("Reasoning", { exact: true }).selectOption("high");
    assert.equal(await page.getByLabel("Reasoning", { exact: true }).inputValue(), "high");
    await page.getByLabel("Scope").selectOption("p");
    await project.selectOption({ label: "Mobile" });
    await page.getByText(/Role model preview/).click();
    await page.getByTestId("effective-plan-architect").getByText(/large/).waitFor();
    await page
      .getByTestId("effective-plan-tester")
      .getByText(/Inherit main session/)
      .waitFor();
    await manage.click();
    await page.getByText("Current plan", { exact: true }).waitFor();
    await page.getByLabel("Global default").selectOption("");
    assert.ok(await remove.isDisabled());
    await button("Edit").click();
    assert.equal(await page.getByLabel("Deep", { exact: true }).inputValue(), "2");
    await page.getByLabel("Plan name").fill("Updated");
    await page.getByTestId("plan-role-tester").getByRole("combobox").first().selectOption("deep");
    await button("Save").click();
    await back.click();
    assert.equal(await project.inputValue(), "new");
    assert.equal(await project.locator("option:checked").innerText(), "Updated");
    await page.getByText(/Role model preview/).click();
    const tester = page.getByTestId("effective-plan-tester");
    await tester.getByText(/Deep.*large/).waitFor();
    assert.match(await tester.innerText(), /Updated/);
    await project.selectOption("");
    await manage.click();
    await page.getByLabel("Global default").selectOption("new");
    assert.ok(await remove.isDisabled());
    await back.click();
    assert.match(await project.locator("option:checked").innerText(), /Updated/);
    await manage.click();
    await page.getByLabel("Global default").selectOption("");
    await remove.click();
    await button("Confirm deletion").click();
    await back.click();
    assert.equal(await project.locator("option").count(), 1);
  } finally {
    await page.close();
  }
});

test(
  "plan role rules support batch tiers, individual models and independent copies",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    try {
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?plans&english`,
      );
      const button = (name) => page.getByRole("button", { name, exact: true });
      const row = (id) => page.getByTestId("plan-role-" + id);
      const strategy = (id) => row(id).getByRole("combobox").first();
      await button("New plan").click();
      await page.getByLabel("Plan name").fill("Original");
      await page.getByLabel("Filter by team").selectOption("pair");
      await page.getByRole("checkbox", { name: "Select all visible" }).click();
      await page.getByLabel("Batch strategy").selectOption("deep");
      await button("Apply").click();
      await page.getByLabel("Filter by team").selectOption("");
      assert.equal(await strategy("architect").inputValue(), "deep");
      assert.equal(await strategy("tester").inputValue(), "deep");
      assert.equal(await strategy("backend").inputValue(), "default");
      await strategy("tester").selectOption("fixed");
      await row("tester").getByLabel("Specific model").selectOption("2");
      await row("tester").getByLabel("Reasoning").selectOption("low");
      await row("tester").getByLabel("Speed").selectOption("priority");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await button("Save").click();
      await button("Copy plan").click();
      assert.equal(await row("tester").getByLabel("Specific model").inputValue(), "2");
      assert.equal(await row("tester").getByLabel("Reasoning").inputValue(), "low");
      assert.equal(await row("tester").getByLabel("Speed").inputValue(), "priority");
      await page.getByLabel("Plan name").fill("Independent");
      await strategy("tester").selectOption("parent");
      await row("tester").getByLabel("Reasoning").selectOption("high");
      await button("Save").click();
      await button("Edit").first().click();
      assert.equal(await strategy("tester").inputValue(), "fixed");
      await button("Cancel").click();
      await button("Edit").last().click();
      assert.equal(await strategy("tester").inputValue(), "parent");
      assert.equal(await row("tester").getByLabel("Reasoning").inputValue(), "high");
      await strategy("tester").selectOption("default");
      await button("Cancel").click();
      await button("Edit").last().click();
      assert.equal(await strategy("tester").inputValue(), "parent");
    } finally {
      await page.close();
    }
  },
);
