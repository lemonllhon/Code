import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { launchPromptManagementFixture } from "./prompt-management-e2e-fixture.mjs";

async function choosePromptOption(page, trigger, name) {
  await trigger.click();
  const list = page.getByRole("listbox");
  await list.getByRole("option", { name, exact: true }).click();
  await list.waitFor({ state: "hidden" });
}

test(
  "narrow project settings preserve inherited rules and recover a mixed-device batch after a lost receipt",
  { timeout: 120000 },
  async (t) => {
    const { page, project, otherProject, errors } = await launchPromptManagementFixture(t, {
      includeCombination: true,
      remoteMember: true,
    });
    await mkdir(join(project, "child"));
    await writeFile(join(project, "AGENTS.md"), "Parent requirement");
    await page.setViewportSize({ width: 400, height: 720 });
    await page.getByRole("button", { name: "/combination-rule" }).click();
    const chatDialog = page.getByRole("dialog");
    await chatDialog.getByRole("button", { name: "Edit", exact: true }).click();
    await chatDialog.getByRole("textbox").fill("Chat-scoped joint policy");
    await chatDialog.getByRole("button", { name: "Save", exact: false }).click();
    await chatDialog.locator("pre").getByText("Chat-scoped joint policy").waitFor();
    await page.keyboard.press("Escape");
    await chatDialog.waitFor({ state: "hidden" });
    await page.getByRole("tab", { name: "Project settings" }).click();
    await choosePromptOption(
      page,
      page.getByRole("combobox", { name: "Project", exact: true }),
      "Project combination",
    );
    const section = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: /Rules for this combination only/ }) })
      .last();
    await section.locator("pre").getByText("Chat-scoped joint policy").waitFor();
    await section.getByRole("button", { name: "Edit", exact: true }).click();
    await section.getByRole("textbox").fill("Coordinate the member builds");
    await section.getByRole("button", { name: "Save", exact: false }).click();
    await section.locator("pre").getByText("Coordinate the member builds").waitFor();
    await page.getByRole("button", { name: "Rules file", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "AGENTS.md" });
    await dialog.getByRole("button", { name: "Clear correction history" }).click();
    assert.equal(await dialog.getByRole("switch").count(), 0);
    await dialog.getByRole("textbox", { name: /Subdirectory/ }).fill("child");
    await dialog.getByRole("button", { name: "View rules" }).click();
    await dialog.getByRole("button", { name: "Add rules in this directory" }).click();
    const editor = dialog.getByRole("textbox", { name: "AGENTS.md" });
    await editor.fill((await editor.inputValue()) + "Child requirement");
    await dialog.getByRole("button", { name: "Create instructions file" }).click();
    await dialog.locator("pre").filter({ hasText: "Child requirement" }).waitFor();
    assert.match(await dialog.locator("pre").innerText(), /Parent requirement/);
    assert.equal(await readFile(join(project, "AGENTS.md"), "utf8"), "Parent requirement");
    await dialog.getByRole("button", { name: "Undo last save" }).click();
    await dialog.getByRole("button", { name: "Add rules in this directory" }).waitFor();
    await assert.rejects(readFile(join(project, "child", "AGENTS.md")), { code: "ENOENT" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("tab", { name: "Project member rules" }).click();
    const bulk = page
      .locator("details")
      .filter({ has: page.getByText("Write a rule to multiple folders", { exact: true }) })
      .first();
    await bulk.locator("summary").click();
    const choices = bulk.getByRole("checkbox");
    await choices.nth(1).waitFor();
    assert.equal(await choices.count(), 2);
    await choices.nth(0).check();
    await choices.nth(1).check();
    await bulk.getByRole("textbox").fill("Check both folders");
    await bulk.getByRole("button", { name: "Preview targets and rule" }).click();
    await bulk.getByRole("button", { name: "Save and verify results" }).click();
    await bulk.getByRole("alert").filter({ hasText: "fixture receipt lost" }).waitFor();
    const savedLocal = await readFile(join(project, "AGENTS.md"), "utf8");
    await page.reload();
    await page.getByRole("tab", { name: "Project settings" }).click();
    await choosePromptOption(
      page,
      page.getByRole("combobox", { name: "Project", exact: true }),
      "Project combination",
    );
    await page.getByRole("tab", { name: "Project member rules" }).click();
    await bulk.locator("summary").click();
    await bulk.getByRole("button", { name: "Save and verify results" }).click();
    await bulk
      .getByRole("button", { name: "Save and verify results" })
      .waitFor({ state: "hidden" });
    for (const folder of [project, otherProject])
      assert.match(await readFile(join(folder, "AGENTS.md"), "utf8"), /Check both folders/);
    assert.equal(await readFile(join(project, "AGENTS.md"), "utf8"), savedLocal);
    assert.equal(await page.evaluate(() => window.remoteRuleFixture.saveCount()), 1);
    assert.deepEqual(errors, []);
  },
);
