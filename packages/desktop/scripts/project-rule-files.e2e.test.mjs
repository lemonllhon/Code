import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { launchPromptManagementFixture } from "./prompt-management-e2e-fixture.mjs";

test(
  "same-directory projects are independently selectable in prompt settings",
  { timeout: 150_000 },
  async (t) => {
    const { page, project, otherProject, combination } = await launchPromptManagementFixture(t, {
      includeCombination: true,
    });
    await page.getByRole("tab", { name: "Project settings" }).click();
    const projects = page.getByRole("combobox", { name: "Project", exact: true });
    async function chooseProject(name) {
      await projects.click();
      await page.getByRole("option", { name, exact: true }).click();
    }
    await chooseProject("Project combination");
    const autoApply = page.getByRole("switch", { name: "Automatically apply to running chats" });
    await autoApply.click();
    await page.waitForFunction(
      async (key) =>
        (await window.promptFixture.readPromptLibrary()).autoApplyDisabledProjects.includes(key),
      combination,
    );
    await chooseProject("project");
    assert.equal(await autoApply.getAttribute("aria-checked"), "true");
    const instructions = page.getByRole("tabpanel", { name: "Automatic rules" });
    await instructions.getByText(join(project, "AGENTS.md"), { exact: true }).waitFor();
    await chooseProject("Project combination");
    assert.equal(await autoApply.getAttribute("aria-checked"), "false");
    await instructions.getByText(join(project, "AGENTS.md"), { exact: true }).waitFor();
    assert.equal(await instructions.getByRole("textbox").count(), 0);
    await page.setViewportSize({ width: 390, height: 520 });
    const memberTab = page.getByRole("tab", { name: "Project member rules" });
    await memberTab.click();
    await instructions.waitFor({ state: "hidden" });
    assert.equal(await memberTab.evaluate((tab) => getComputedStyle(tab, "::after").opacity), "1");
    const members = page.getByRole("tabpanel", { name: "Project member rules" });
    await members.getByRole("button", { name: /Primary member/ }).waitFor();
    assert.equal(await members.getByRole("listitem").count(), 2);
    const member = members.getByRole("button", { name: /other-project/ });
    await member.click();
    const ruleDialog = page.getByRole("dialog", { name: "AGENTS.md" });
    await ruleDialog.getByText("package.json", { exact: true }).waitFor();
    await ruleDialog.getByText("check", { exact: true }).waitFor();
    await ruleDialog.getByRole("button", { name: "Edit", exact: true }).click();
    const memberBody = Array.from({ length: 35 }, (_, index) => `Member rule ${index + 1}`).join(
      "\n",
    );
    await ruleDialog.getByRole("textbox", { name: "AGENTS.md" }).fill(memberBody);
    const save = ruleDialog.getByRole("button", { name: "Create instructions file" });
    const saveBounds = await save.boundingBox();
    assert.ok(saveBounds && saveBounds.y + saveBounds.height <= 520);
    await save.click();
    await ruleDialog.locator("pre").filter({ hasText: "Member rule 35" }).waitFor();
    assert.equal(await readFile(join(otherProject, "AGENTS.md"), "utf8"), memberBody);
    await assert.rejects(readFile(join(project, "AGENTS.md"), "utf8"), { code: "ENOENT" });
    await page.keyboard.press("Escape");
    await ruleDialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() =>
      document.activeElement?.textContent?.includes("other-project"),
    );
    await chooseProject("project");
    await memberTab.click();
    await members.getByRole("button", { name: /Primary member/ }).waitFor();
    assert.equal(await members.getByRole("listitem").count(), 1);
  },
);
