import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
  "prompt settings distinguish rules from model prompts and keep editor actions visible",
  {
    timeout: 240_000,
  },
  async (t) => {
    const { page, project, combination, libraryPath, errors } = await launchPromptManagementFixture(
      t,
      { includeCombination: true },
    );
    page.setDefaultTimeout(20_000);
    const rules = page.getByRole("tab", { name: "Project settings" });
    const prompts = page.getByRole("tab", { name: "Model prompts" });
    await rules.click();
    await choosePromptOption(
      page,
      page.getByRole("combobox", { name: "Project", exact: true }),
      "project",
    );
    assert.equal(await rules.getAttribute("aria-selected"), "true");
    assert.equal(await prompts.getAttribute("aria-selected"), "false");
    await page.getByRole("button", { name: "Rules file", exact: true }).click();
    const ruleFile = page.getByRole("dialog", { name: "AGENTS.md" });
    await ruleFile.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = ruleFile.getByRole("textbox", { name: "AGENTS.md" });
    await editor.fill("Run tests before committing.");
    await page.keyboard.press("Escape");
    assert.equal(await editor.inputValue(), "Run tests before committing.");
    await ruleFile.getByRole("button", { name: "Create instructions file" }).click();
    await editor.waitFor({ state: "hidden" });
    await ruleFile.locator("pre").filter({ hasText: "Run tests before committing." }).waitFor();
    assert.equal(
      await readFile(join(project, "AGENTS.md"), "utf8"),
      "Run tests before committing.",
    );
    await page.keyboard.press("Escape");
    await ruleFile.waitFor({ state: "hidden" });
    const autoApply = page.getByRole("switch", { name: "Automatically apply to running chats" });
    assert.equal(await autoApply.getAttribute("aria-checked"), "true");
    await autoApply.click();
    await page.waitForFunction(
      async () =>
        (await window.promptFixture.readPromptLibrary()).autoApplyDisabledProjects.length === 1,
    );
    await autoApply.click();
    await page.waitForFunction(
      async () =>
        (await window.promptFixture.readPromptLibrary()).autoApplyDisabledProjects.length === 0,
    );
    await prompts.click();
    await page.getByText("Project rules take precedence", { exact: false }).waitFor();
    assert.equal(await page.getByRole("combobox", { name: /^(Scope|Project)$/ }).count(), 0);

    await page.getByRole("button", { name: "New group" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Group name" }).fill("Reviews");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Add prompt to Reviews" }).click();
    const content = dialog.getByRole("tab", { name: "Content", exact: true });
    const bindings = dialog.getByRole("tab", { name: "Model and project bindings" });
    const versions = dialog.getByRole("tab", { name: "Versions" });
    const footer = dialog.locator('[data-slot="dialog-footer"]:visible');
    const save = footer.getByRole("button", { name: "Save prompt" });
    const textArea = dialog.getByRole("textbox", { name: "Markdown content" });
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Review");
    const originalBody = Array.from({ length: 60 }, (_, index) => `Review item ${index + 1}`).join(
      "\n",
    );
    await textArea.fill(originalBody);
    await page.mouse.click(4, 4);
    assert.equal(await textArea.inputValue(), originalBody);
    await save.click();
    await footer.getByText("Saved", { exact: true }).waitFor();
    await versions.click();
    await dialog.getByRole("button", { name: "Version 1", exact: true }).waitFor();
    await bindings.click();
    await dialog.getByRole("button", { name: "Bind model" }).waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const leaf = page.getByRole("button", { name: "Review", exact: true });
    await leaf.hover();
    const hover = page.getByTestId("prompt-hover-body");
    await hover.waitFor({ state: "visible" });
    assert.equal(await hover.evaluate((element) => element.scrollTop), 0);
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, 302);
    await page.waitForFunction(
      () => document.querySelector("[data-testid=prompt-hover-body]")?.scrollTop > 100,
    );
    assert.equal(await page.evaluate(() => window.scrollY), before);
    assert.match(await hover.innerText(), /Review item 60/);
    await leaf.click();
    assert.match(await dialog.innerText(), /Review item 60/);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Edit prompt Review" }).click();
    await dialog.getByRole("textbox", { name: "Markdown content" }).fill(originalBody + "\nDraft");
    assert.equal(await save.isEnabled(), true);
    await page.setViewportSize({ width: 390, height: 440 });
    await save.scrollIntoViewIfNeeded();
    const position = await save.boundingBox();
    const editorBox = await dialog.boundingBox();
    assert.ok(
      position && editorBox && position.y + position.height <= editorBox.y + editorBox.height,
    );
    assert.ok(
      await textArea.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop > 0;
      }),
    );
    assert.deepEqual(await save.boundingBox(), position);
    await page.setViewportSize({ width: 400, height: 700 });
    await bindings.click();
    await content.click();
    assert.equal(
      await dialog.getByRole("textbox", { name: "Markdown content" }).inputValue(),
      originalBody + "\nDraft",
    );
    await bindings.click();
    await dialog.getByRole("button", { name: "Bind model" }).click();
    const form = page
      .locator("form")
      .filter({ has: page.getByRole("textbox", { name: "Plan name" }) });
    assert.equal(
      await form.getByRole("combobox", { name: "Model", exact: true }).isDisabled(),
      true,
    );
    await choosePromptOption(
      page,
      form.getByRole("combobox", { name: "Provider connection" }),
      "Demo · OAuth",
    );
    const model = form.getByRole("combobox", { name: "Model", exact: true });
    await model.press("Enter");
    await page
      .getByRole("listbox")
      .getByRole("option", { name: "demo-model", exact: true })
      .press("Enter");
    await page.getByRole("listbox").waitFor({ state: "hidden" });
    await choosePromptOption(
      page,
      form.getByRole("combobox", { name: "Prompt version" }),
      "Version 1",
    );
    const scope = form.getByRole("group", { name: "Projects", exact: true });
    const firstProject = scope.getByRole("checkbox", { name: "project", exact: true });
    const secondProject = scope.getByRole("checkbox", { name: "Project combination", exact: true });
    await firstProject.setChecked(true);
    await secondProject.setChecked(true);
    await page.mouse.click(4, 4);
    assert.equal(await bindings.getAttribute("aria-selected"), "true");
    await versions.click();
    await bindings.click();
    assert.equal((await model.innerText()).trim(), "demo-model");
    assert.equal(await secondProject.isChecked(), true);
    await footer.getByRole("button", { name: "Save binding" }).click();
    await page.waitForFunction(
      async () => (await window.promptFixture.readPromptLibrary()).plans.length === 2,
    );
    const sharedPlans = JSON.parse(await readFile(libraryPath, "utf8")).plans;
    assert.deepEqual(
      new Set(sharedPlans.map((plan) => plan.project)),
      new Set([project, combination]),
    );
    assert.equal(new Set(sharedPlans.map((plan) => plan.promptId)).size, 1);
    await dialog.getByRole("button", { name: /Review.*Demo.*OAuth/ }).click();
    assert.equal(await secondProject.isChecked(), true);
    await secondProject.setChecked(false);
    await footer.getByRole("button", { name: "Save binding" }).click();
    await page.waitForFunction(
      async () => (await window.promptFixture.readPromptLibrary()).plans.length === 1,
    );
    assert.equal(
      JSON.parse(await readFile(libraryPath, "utf8")).plans[0].id,
      sharedPlans.find((plan) => plan.project === project).id,
    );
    await page.getByRole("button", { name: "Bind model" }).waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Add prompt to Reviews" }).click();
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("API review");
    await dialog.getByRole("textbox", { name: "Markdown content" }).fill("Review the API.");
    await dialog.getByRole("button", { name: "Save prompt" }).click();
    await bindings.click();
    await page.getByRole("button", { name: "Bind model" }).click();
    const apiForm = form;
    await choosePromptOption(
      page,
      apiForm.getByRole("combobox", { name: "Provider connection" }),
      "Demo · API",
    );
    await choosePromptOption(
      page,
      apiForm.getByRole("combobox", { name: "Model", exact: true }),
      "demo-model",
    );
    await firstProject.setChecked(true);
    await footer.getByRole("button", { name: "Save binding" }).click();
    await page.waitForFunction(
      async () => (await window.promptFixture.readPromptLibrary()).plans.length === 2,
    );
    await apiForm.waitFor({ state: "hidden" });
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await rules.click();
    const fallback = page.getByRole("combobox", { name: "When the model has no binding" });
    await choosePromptOption(page, fallback, "Project default · Reviews / Review");
    await page.waitForFunction(
      async () =>
        (await window.promptFixture.readPromptLibrary()).projectFallbacks[0]?.fallback.kind ===
        "prompt",
    );
    await choosePromptOption(page, fallback, "No model prompt");
    await page.waitForFunction(
      async () => (await window.promptFixture.readPromptLibrary()).projectFallbacks.length === 0,
    );
    await prompts.click();
    await page.getByRole("button", { name: "Edit group Reviews" }).click();
    await choosePromptOption(
      page,
      dialog.getByRole("combobox", { name: "Group default prompt" }),
      "Review",
    );
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await rules.click();
    await choosePromptOption(page, fallback, "Group default · Reviews");
    await page.waitForFunction(
      async () =>
        (await window.promptFixture.readPromptLibrary()).projectFallbacks[0]?.fallback.kind ===
        "group",
    );
    await prompts.click();
    await page.getByRole("button", { name: "Edit group Reviews" }).click();
    await dialog.getByRole("textbox", { name: "Group name" }).fill("Code review");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    const group = page.getByRole("button", { name: "Code review", exact: true });
    await group.click();
    await leaf.waitFor({ state: "hidden" });
    await group.click();
    await page.getByRole("button", { name: "Edit prompt Review" }).click();
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Review new");
    await dialog.getByRole("textbox", { name: "Markdown content" }).fill("Review the diff.");
    await save.click();
    await footer.getByText("Saved", { exact: true }).waitFor();
    assert.equal(await save.isDisabled(), true);
    const library = JSON.parse(await readFile(libraryPath, "utf8"));
    const oauthPrompt = library.prompts.find((prompt) => prompt.title === "Review new");
    const apiPrompt = library.prompts.find((prompt) => prompt.title === "API review");
    assert.deepEqual(oauthPrompt.folders, ["Code review"]);
    assert.equal(oauthPrompt.versions.length, 2);
    assert.equal(library.plans[0].promptId, oauthPrompt.id);
    assert.equal(library.plans[0].selection.providerId, "oauth-test");
    assert.equal(library.plans[0].version, 1);
    assert.equal(library.plans[1].promptId, apiPrompt.id);
    assert.equal(library.plans[1].selection.providerId, "api-test");
    assert.equal(library.plans[1].version, null);
    assert.equal(library.groups[0].defaultPromptId, oauthPrompt.id);
    assert.deepEqual(library.projectFallbacks[0].fallback.folders, ["Code review"]);

    await versions.click();
    await dialog.getByRole("button", { name: "Version 1", exact: true }).click();
    assert.match(await dialog.getByTestId("prompt-version-preview").innerText(), /Review item 60/);
    await page.setViewportSize({ width: 1080, height: 760 });
    await dialog.getByRole("button", { name: "Delete version 1" }).click();
    const confirmation = page.getByRole("alertdialog");
    await confirmation.getByText(/1 model binding/).waitFor();
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    assert.equal(
      await readFile(libraryPath, "utf8")
        .then(JSON.parse)
        .then((value) => value.plans[0].version),
      1,
    );
    await dialog.getByRole("button", { name: "Delete version 1" }).click();
    await confirmation.getByRole("button", { name: "Delete version", exact: true }).click();
    await confirmation.waitFor({ state: "hidden" });
    assert.equal(await dialog.getByRole("button", { name: "Delete version 2" }).isDisabled(), true);
    const versionDeleted = JSON.parse(await readFile(libraryPath, "utf8"));
    assert.equal(versionDeleted.plans[0].version, null);
    assert.equal(
      versionDeleted.prompts.find((prompt) => prompt.id === oauthPrompt.id).versions.length,
      1,
    );
    await content.click();
    await dialog.getByRole("button", { name: "Delete prompt" }).click();
    await confirmation.getByRole("heading", { name: "Delete “Review new”?" }).waitFor();
    await confirmation.getByRole("button", { name: "Delete prompt" }).click();
    await page
      .getByRole("button", { name: "Review new", exact: true })
      .waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Edit group Code review" }).click();
    await dialog.getByRole("button", { name: "Delete group" }).click();
    await confirmation.getByRole("button", { name: "Delete group" }).click();
    await group.waitFor({ state: "hidden" });
    const removed = JSON.parse(await readFile(libraryPath, "utf8"));
    assert.equal(
      removed.prompts.every((prompt) => prompt.archived),
      true,
    );
    assert.deepEqual(removed.plans, []);
    assert.deepEqual(removed.groups, []);
    assert.deepEqual(removed.projectFallbacks, []);
    assert.equal(
      await readFile(join(project, "AGENTS.md"), "utf8"),
      "Run tests before committing.",
    );
    const summary = page.locator("summary").filter({ hasText: "Recorded prompt" });
    await summary.hover();
    assert.equal(await summary.evaluate((element) => getComputedStyle(element).cursor), "pointer");
    await summary.click();
    await page.getByText("Review the changes.", { exact: true }).waitFor({ state: "visible" });
    assert.deepEqual(errors, []);
  },
);

test("open and new model menus track project prompt bindings", { timeout: 150_000 }, async (t) => {
  const { page, project, errors, openPicker } = await launchPromptManagementFixture(t);
  const change = (update) =>
    page.evaluate(async (change) => {
      const { revision } = await window.promptFixture.readPromptLibrary();
      return window.promptFixture.changePromptLibrary({ expectedRevision: revision, change });
    }, update);
  const { prompts } = await change({
    kind: "savePrompt",
    title: "Review",
    folders: [],
    content: "Review the diff.",
  });
  const [prompt] = prompts;
  await change({
    kind: "setProjectPromptFallback",
    project,
    fallback: { kind: "prompt", promptId: prompt.id },
  });
  const openMenu = await openPicker(project, 400);
  const modelRow = (picker, providerId) =>
    picker.locator(`[data-testid^="chat-model-select-item"][data-testid*="${providerId}"]`);
  const badge = (picker, providerId) => modelRow(picker, providerId).getByText("Bound prompt");
  await modelRow(openMenu, "oauth-test").waitFor();
  assert.equal(await openMenu.getByText("Bound prompt").count(), 0);

  const binding = {
    kind: "savePlan",
    project,
    promptId: prompt.id,
    title: "Review",
    version: null,
    makeDefault: false,
    selection: { providerId: "oauth-test", modelId: "demo-model" },
  };
  const bound = await change(binding);
  await badge(openMenu, "oauth-test").waitFor();
  const oauthRow = modelRow(openMenu, "oauth-test");
  await oauthRow.locator("[data-model-input-capability=vision]").waitFor();
  await oauthRow.locator("[data-model-billing=multiplier]").waitFor();
  assert.notEqual(
    await badge(openMenu, "oauth-test").evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
    "rgba(0, 0, 0, 0)",
  );
  assert.equal(await badge(openMenu, "api-test").count(), 0);

  const rebound = await change({
    ...binding,
    id: bound.plans[0].id,
    selection: { providerId: "api-test", modelId: "demo-model" },
  });
  await badge(openMenu, "api-test").waitFor();
  await badge(openMenu, "oauth-test").waitFor({ state: "hidden" });
  const newPicker = await openPicker(project, 1024);
  await newPicker.getByRole("menuitem", { name: "API models" }).hover();
  await badge(newPicker, "api-test").waitFor();
  await modelRow(newPicker, "api-test").click();
  assert.match(
    await newPicker
      .getByRole("button", { name: "Choose model" })
      .getAttribute("data-model-current-value"),
    /api-test/,
  );

  const otherProject = await openPicker(project + "-other", 400);
  await modelRow(otherProject, "api-test").waitFor();
  assert.equal(await otherProject.getByText("Bound prompt").count(), 0);
  const removed = await change({ kind: "deletePlan", id: rebound.plans[0].id });
  await badge(openMenu, "api-test").waitFor({ state: "hidden" });
  assert.equal(removed.projectFallbacks[0].fallback.promptId, prompt.id);
  assert.deepEqual(errors, []);
});
