import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function openPicker(browser, port, viewport = { width: 1200, height: 900 }) {
  const page = await browser.newPage({ viewport });
  await page.goto(`http://127.0.0.1:${port}/test/fixtures/project-form.html?mixed&english`);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const project = page.getByTestId("create-project-dialog");
  await project.getByTestId("project-add-remote-folder").click();
  const picker = page.getByTestId("remote-project-folder-picker");
  return { page, project, picker };
}

async function connect(page, picker, id = "A") {
  await picker.getByRole("combobox").click();
  await page.getByRole("option", { name: new RegExp(`Device ${id}`) }).click();
  await picker.getByRole("button", { name: "Connect device", exact: true }).click();
  await picker.getByRole("button", { name: "Add folder", exact: true }).waitFor();
  await page.waitForFunction(
    () =>
      !document.querySelector(
        '[data-testid="remote-project-folder-picker"] [data-testid="remote-folder-confirm"]',
      )?.disabled,
  );
}

test(
  "remote directory picker supports creating a new folder, handles errors, and isolates device switches",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const { page, project, picker } = await openPicker(browser, port);
    await connect(page, picker);

    const newFolderTrigger = picker.getByTestId("directory-browser-new-folder-trigger");
    const confirm = picker.getByRole("button", { name: "Add folder", exact: true });
    const pathInput = picker.getByRole("textbox", { name: "Folder path or name", exact: true });

    // Unsubmitted path disables New folder so users cannot create inside an ambiguous parent.
    await pathInput.fill("/tmp");
    assert.ok(await newFolderTrigger.isDisabled());
    await picker.getByRole("button", { name: "Clear input", exact: true }).click();
    assert.ok(await newFolderTrigger.isEnabled());

    // Open inline form -> disables confirming parent folder; Escape closes only the inline form.
    await newFolderTrigger.click();
    const form = picker.getByTestId("directory-browser-new-folder-form");
    const nameInput = picker.getByTestId("directory-browser-new-folder-input");
    await form.waitFor();
    assert.ok(await confirm.isDisabled(), "cannot confirm parent while creating a folder");
    await page.keyboard.press("Escape");
    await form.waitFor({ state: "hidden" });
    assert.ok(await picker.isVisible(), "Escape only closes inline folder form, not the dialog");
    assert.ok(await confirm.isEnabled());

    // Invalid name is rejected client-side without issuing an RPC call.
    await newFolderTrigger.click();
    const callsBeforeInvalid = await page.evaluate(
      () => globalThis.__mixedDirectoryBrowser.createCalls().length,
    );
    await nameInput.fill("../escape");
    await nameInput.press("Enter");
    await picker
      .getByTestId("directory-browser-new-folder-error")
      .filter({ hasText: "Invalid folder name" })
      .waitFor();
    assert.equal(
      await page.evaluate(() => globalThis.__mixedDirectoryBrowser.createCalls().length),
      callsBeforeInvalid,
    );

    // Duplicate (EEXIST), permission denied (EACCES), and legacy remote unsupported errors preserve input.
    await nameInput.fill("src");
    await nameInput.press("Enter");
    await picker
      .getByTestId("directory-browser-new-folder-error")
      .filter({ hasText: "already exists" })
      .waitFor();
    assert.equal(await nameInput.inputValue(), "src");

    await nameInput.fill("denied-folder");
    await nameInput.press("Enter");
    await picker
      .getByTestId("directory-browser-new-folder-error")
      .filter({ hasText: "permission" })
      .waitFor();

    await nameInput.fill("unsupported-remote");
    await nameInput.press("Enter");
    await picker
      .getByTestId("directory-browser-new-folder-error")
      .filter({ hasText: "does not support creating folders" })
      .waitFor();

    // Valid name creates the directory, enters it automatically, and enables Add folder.
    await nameInput.fill("  my-new-service  ");
    await nameInput.press("Enter");
    await form.waitFor({ state: "hidden" });
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="directory-browser-path"]')?.value ===
        "/app/my-new-service",
    );
    await picker.getByText("No subdirectories", { exact: true }).waitFor();
    assert.ok(await confirm.isEnabled());

    // Going up to /app lists the newly created folder; entering and confirming adds it to the project.
    await picker.getByRole("button", { name: "Parent folder", exact: true }).click();
    const list = picker.getByTestId("directory-browser-list");
    await list.getByRole("button", { name: "my-new-service", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="directory-browser-path"]')?.value ===
        "/app/my-new-service",
    );
    await confirm.click();
    await project.locator('[data-project-member="/app/my-new-service"]').waitFor();

    // Reopen remote picker to verify read-error disables creation and stale create response is discarded on device switch.
    await project.getByTestId("project-add-remote-folder").click();
    await picker.getByRole("combobox").click();
    await page.getByRole("option", { name: /Device A/ }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="directory-browser-path"]')?.value === "/app",
    );
    await pathInput.fill("/denied");
    await pathInput.press("Enter");
    await picker.getByRole("alert").filter({ hasText: "fixture-permission-denied" }).waitFor();
    assert.ok(await newFolderTrigger.isDisabled());

    await picker.getByRole("button", { name: "Home folder", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="directory-browser-path"]')?.value === "/app",
    );
    await newFolderTrigger.click();
    await nameInput.fill("slow-folder");
    await nameInput.press("Enter");
    await page.waitForFunction(() =>
      globalThis.__mixedDirectoryBrowser.createCalls().some((call) => call.name === "slow-folder"),
    );

    await picker.getByRole("combobox").click();
    await page.getByRole("option", { name: /Device B/ }).click();
    await picker.getByRole("button", { name: "Connect device", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="directory-browser-path"]')?.value === "/app",
    );
    await page.evaluate(() => globalThis.__mixedDirectoryBrowser.releaseCreate("slow-folder"));
    assert.equal(await pathInput.inputValue(), "/app");
    await confirm.click();
    const deviceBMember = project.locator('[data-project-member="/app"]');
    await deviceBMember.getByRole("img", { name: "Remote · Device B", exact: true }).waitFor();
  },
);
