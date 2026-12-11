import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { launchPromptManagementFixture } from "../packages/desktop/scripts/prompt-management-e2e-fixture.mjs";

async function selectProject(page, name) {
  await page.getByRole("tab", { name: "Project settings" }).click();
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

test(
  "member rows include the primary folder and edit each file independently",
  { timeout: 120000 },
  async (t) => {
    const { page, project, otherProject, errors } = await launchPromptManagementFixture(t, {
      includeCombination: true,
    });
    const mainFile = join(project, "AGENTS.md");
    const otherFile = join(otherProject, "AGENTS.md");
    await writeFile(mainFile, "Main baseline");
    await writeFile(otherFile, "Member baseline");
    await page.setViewportSize({ width: 390, height: 640 });
    const memberTab = page.getByRole("tab", { name: "Project member rules" });
    const rows = page.getByRole("list", { name: "Project member rules" });
    await selectProject(page, "project");
    assert.equal(
      await page.getByRole("heading", { name: /Project collaboration rules/ }).count(),
      0,
    );
    await memberTab.click();
    await rows.waitFor();
    assert.equal(await rows.getByRole("listitem").count(), 1);
    await rows.getByRole("button", { name: /Primary member/ }).waitFor();
    await selectProject(page, "Project combination");
    await memberTab.click();
    await rows.waitFor();
    assert.equal(await rows.getByRole("listitem").count(), 2);
    assert.equal(
      await page.getByText("Write a rule to multiple folders", { exact: true }).count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("tabpanel", { name: "Project member rules" })
        .getByRole("checkbox")
        .count(),
      0,
    );
    const dialog = page.getByRole("dialog", { name: "AGENTS.md" });
    async function editMember(name, before, after) {
      await rows.getByRole("button", { name }).click();
      await dialog.getByText(before, { exact: true }).waitFor();
      await dialog.getByRole("button", { name: "Edit", exact: true }).click();
      await dialog.getByRole("textbox", { name: "AGENTS.md" }).fill(after);
      await dialog.getByRole("button", { name: "Save", exact: false }).click();
      await dialog.locator("pre").filter({ hasText: after }).waitFor();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
    }
    await editMember(/Primary member/, "Main baseline", "Main edits");
    assert.equal(await readFile(mainFile, "utf8"), "Main edits");
    assert.equal(await readFile(otherFile, "utf8"), "Member baseline");
    await editMember(/other-project/, "Member baseline", "Member edits");
    assert.equal(await readFile(otherFile, "utf8"), "Member edits");
    assert.equal(await readFile(mainFile, "utf8"), "Main edits");
    assert.deepEqual(errors, []);
  },
);

test(
  "a directly configured multi-member project saves coordination in its own definition",
  { timeout: 120000 },
  async (t) => {
    const { page, project, otherProject, errors } = await launchPromptManagementFixture(t, {
      includeCombination: true,
    });
    const result = await page.evaluate(
      async ({ project, otherProject }) => {
        const settings = await window.promptFixture.getSettings();
        const base = settings.projectDefinitions.projects.find((item) => item.id === "base");
        return window.promptFixture.mutateProject({
          type: "save",
          projectId: base.id,
          expectedRevision: base.revision ?? 0,
          operationId: "configure-base-members",
          project: { ...base, sourceFolderPaths: [project, otherProject] },
        });
      },
      { project, otherProject },
    );
    assert.equal(result.status, "applied", result.reason);
    await page.reload();
    await selectProject(page, "project");
    const collaboration = page
      .locator("section")
      .filter({
        has: page.getByRole("heading", {
          name: "Project collaboration rules · project",
          exact: true,
        }),
      })
      .last();
    await collaboration.getByRole("button", { name: "Edit", exact: true }).click();
    await collaboration.getByRole("textbox").fill("Run contract checks before integration");
    await collaboration.getByRole("button", { name: "Save", exact: false }).click();
    const preview = collaboration
      .locator("pre")
      .filter({ hasText: "Run contract checks before integration" });
    const error = collaboration.getByRole("alert");
    await preview.or(error).waitFor();
    assert.equal(await error.allTextContents().then((messages) => messages.join("\n")), "");
    await page.reload();
    await selectProject(page, "project");
    await preview.waitFor();
    const definitions = await page.evaluate(
      async () => (await window.promptFixture.getSettings()).projectDefinitions.projects,
    );
    const saved = definitions.find((item) => item.id === "base");
    assert.equal(saved.baseProjectId, undefined);
    assert.equal(saved.combinationRule.members.length, 2);
    assert.equal(saved.combinationRule.content, "Run contract checks before integration");
    assert.equal(
      definitions.find((item) => item.baseProjectId === "base").combinationRule,
      undefined,
    );
    for (const folder of [project, otherProject])
      await assert.rejects(readFile(join(folder, "AGENTS.md")), { code: "ENOENT" });
    assert.deepEqual(errors, []);
  },
);
