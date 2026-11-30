import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

function projectRow(section, id) {
  return section
    .getByTestId("project-management-row")
    .and(section.locator(`[data-project-id="${id}"]`));
}

async function setProjectFilter(page, section, name) {
  await section.getByTestId("project-management-filter").click();
  await page.getByRole("option", { name, exact: true }).click();
}

test(
  "settings project management filters and restores projects by their exact identity",
  {
    timeout: 180_000,
  },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      await t.test(`${width}px settings navigation, batch archive and restore`, async () => {
        const compact = width === 390;
        const page = await browser.newPage({
          viewport: { width, height: 844 },
          hasTouch: compact,
        });
        page.setDefaultTimeout(15_000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const theme = compact ? "zai-light" : "zai-dark";
        const url = `http://127.0.0.1:${port}/test/fixtures/settings-entry.html?projectManagement&lang=en&theme=${theme}`;
        async function openProjectManagement() {
          await page.goto(url, { waitUntil: "commit" });
          await page.getByTestId("task-settings-button").click();
          const settings = page.getByTestId("settings-page");
          const navigation = settings.getByRole("button", {
            name: /^project management$/i,
          });
          await navigation.press("Enter");
          const projects = settings.getByTestId("project-management");
          await projects.waitFor();
          return projects;
        }
        const state = () => page.evaluate(() => globalThis.__settingsProjectManagement.projects());
        const commands = () => page.evaluate(() => globalThis.__settingsProjectManagement.calls());
        try {
          let projects = await openProjectManagement();
          await setProjectFilter(page, projects, "All projects");
          const search = projects.getByTestId("project-management-search");
          const local = projectRow(projects, "local-shared");
          const remote = projectRow(projects, "remote-shared");
          const archived = projectRow(projects, "archived-workspace");
          await local.waitFor();
          await remote.waitFor();
          await archived.waitFor();
          assert.equal(await remote.getAttribute("data-project-kind"), "remote");
          await local.getByText("Sessions · 0", { exact: true }).waitFor();
          assert.equal(
            await remote.getByTestId("project-management-sessions").innerText(),
            "Sessions · —",
          );
          await search.fill("member-only");
          await remote.waitFor({ state: "hidden" });
          await local.waitFor();
          await search.fill("shared-workspace");
          await page.waitForFunction(
            () => document.querySelectorAll('[data-testid="project-management-row"]').length === 2,
          );
          await local.getByTestId("project-management-select").press("Space");
          await remote.getByTestId("project-management-select").click();

          const archiveSelected = projects.getByTestId("project-management-archive-selected");
          await archiveSelected.press("Enter");
          const dialog = page.getByTestId("project-management-confirm");
          await dialog.waitFor();
          assert.equal((await commands()).length, 0);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          assert.equal((await commands()).length, 0);
          assert.equal(await local.getAttribute("data-project-state"), "active");
          assert.equal(await remote.getAttribute("data-project-state"), "active");

          await page.evaluate(() =>
            globalThis.__settingsProjectManagement.failNextArchive("remote-shared"),
          );
          await archiveSelected.click();
          await dialog.getByTestId("project-management-confirm-submit").click();
          const retry = dialog.getByRole("button", { name: "Retry", exact: true });
          await retry.waitFor();
          assert.equal(await local.getAttribute("data-project-state"), "archived");
          assert.equal(await remote.getAttribute("data-project-state"), "active");
          assert.equal(await dialog.getByRole("listitem").count(), 1);
          await retry.click();
          await dialog.waitFor({ state: "hidden" });
          for (const id of ["local-shared", "remote-shared"]) {
            await projects
              .locator(`[data-project-id="${id}"][data-project-state="archived"]`)
              .waitFor();
          }
          let applied = await state();
          assert.equal(applied.filter((row) => row.archivedAt).length, 3);
          assert.equal(applied.find((row) => row.id === "hidden-workspace").archivedAt, undefined);
          assert.deepEqual(
            (await commands()).map(({ type, projectId }) => [type, projectId]).sort(),
            [
              ["archive", "local-shared"],
              ["archive", "remote-shared"],
              ["archive", "remote-shared"],
            ],
          );

          await setProjectFilter(page, projects, "Archived");
          await local.getByTestId("project-management-select").click();
          const restoreSelected = projects.getByTestId("project-management-restore-selected");
          await restoreSelected.click();
          await dialog.getByTestId("project-management-confirm-submit").click();
          await local.waitFor({ state: "hidden" });
          await remote.waitFor();
          applied = await state();
          assert.equal(applied.find((row) => row.id === "local-shared").archivedAt, undefined);
          assert.equal(
            applied.find((row) => row.id === "local-shared").primaryFolderPath,
            "/fixture/shared-workspace",
          );
          assert.equal(applied.find((row) => row.id === "remote-shared").archivedAt > 0, true);

          projects = await openProjectManagement();
          await setProjectFilter(page, projects, "Hidden from sidebar");
          await projectRow(projects, "hidden-workspace").waitFor();
          assert.equal(await projectRow(projects, "local-shared").count(), 0);
          assert.equal(
            await projects.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
            true,
          );

          await projects.getByTestId("project-management-create").click();
          const create = page.getByTestId("create-project-dialog");
          await create.waitFor();
          await page.keyboard.press("Escape");
          await create.waitFor({ state: "hidden" });

          await setProjectFilter(page, projects, "All projects");
          await local.getByTestId("project-management-row-actions").click();
          await page.getByRole("menuitem", { name: "Edit project", exact: true }).click();
          const editor = page.getByTestId("sidebar-project-editor");
          const name = editor.getByLabel("Project name", { exact: true });
          await name.waitFor();
          assert.equal(await name.inputValue(), "Shared Workspace");
          assert.deepEqual(
            await editor
              .locator("[data-project-member]")
              .evaluateAll((members) => members.map((member) => member.dataset.projectMember)),
            ["/fixture/shared-workspace", "/fixture/member-only"],
          );
          await name.fill("Renamed Local Workspace");
          await editor.getByRole("button", { name: "Save", exact: true }).click();
          await editor.waitFor({ state: "hidden" });
          await local.getByText("Renamed Local Workspace", { exact: true }).waitFor();
          await remote.getByText("Shared Workspace", { exact: true }).waitFor();
          const lastCommand = (await commands()).at(-1);
          assert.equal(lastCommand.type, "save");
          assert.equal(lastCommand.projectId, "local-shared");
          assert.deepEqual(errors, [], diagnostics());
        } finally {
          await page.close();
        }
      });
    }
  },
);
