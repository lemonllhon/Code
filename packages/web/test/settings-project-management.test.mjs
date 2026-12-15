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
  await page.getByRole("listbox", { includeHidden: true }).waitFor({ state: "detached" });
}

test(
  "settings project management filters, restores, and deletes projects by their exact identity",
  {
    timeout: 180_000,
  },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      await t.test(`${width}px settings navigation and project lifecycle`, async () => {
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
        const cleanupCalls = () =>
          page.evaluate(() => globalThis.__settingsProjectManagement.cleanupCalls());
        const dialog = page.getByTestId("project-management-confirm");
        const permanentDelete = dialog.getByRole("button", {
          name: "Delete permanently",
          exact: true,
        });
        async function openPermanentDeletion(row) {
          const menu = row.getByTestId("project-management-row-actions");
          const item = page.getByRole("menuitem", {
            name: "Delete project permanently…",
            exact: true,
          });
          if (compact) {
            await menu.tap();
            await item.tap();
          } else {
            await menu.click();
            await item.click();
          }
          await dialog.waitFor();
        }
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
          await create.getByRole("button", { name: "Cancel", exact: true }).click();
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

          const beforeDelete = await commands();
          const beforeRemote = (await state()).find((project) => project.id === "remote-shared");
          await openPermanentDeletion(local);
          await page.getByRole("menu", { includeHidden: true }).waitFor({ state: "detached" });
          assert.match(await dialog.textContent(), /source folders/i);
          const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
          await cancel.press("Enter");
          await dialog.waitFor({ state: "detached" });
          const rowMenu = await local.getByTestId("project-management-row-actions").elementHandle();
          await page.waitForFunction((trigger) => document.activeElement === trigger, rowMenu);
          assert.deepEqual(await cleanupCalls(), []);
          assert.deepEqual(await commands(), beforeDelete);

          await openPermanentDeletion(local);
          await permanentDelete.click();
          await local.waitFor({ state: "hidden" });
          await remote.waitFor();
          assert.deepEqual(await cleanupCalls(), [{ workspacePath: "/fixture/shared-workspace" }]);
          assert.deepEqual(
            (await state()).find((project) => project.id === "remote-shared"),
            beforeRemote,
          );
          assert.deepEqual(
            (await commands())
              .slice(beforeDelete.length)
              .map(({ type, projectId }) => [type, projectId]),
            [["remove", "local-shared"]],
          );

          await setProjectFilter(page, projects, "Archived");
          await openPermanentDeletion(archived);
          await permanentDelete.click();
          await archived.waitFor({ state: "hidden" });
          await remote.waitFor();
          assert.deepEqual(await cleanupCalls(), [
            { workspacePath: "/fixture/shared-workspace" },
            { workspacePath: "/fixture/archived" },
          ]);
          assert.deepEqual(
            (await commands())
              .slice(beforeDelete.length)
              .map(({ type, projectId }) => [type, projectId]),
            [
              ["remove", "local-shared"],
              ["remove", "archived-workspace"],
            ],
          );

          await setProjectFilter(page, projects, "All projects");
          const hidden = projectRow(projects, "hidden-workspace");
          const cleanupRetry = projectRow(projects, "retry-workspace");
          await hidden.getByTestId("project-management-select").click();
          await cleanupRetry.getByTestId("project-management-select").click();
          await page.evaluate(() =>
            globalThis.__settingsProjectManagement.failNextCleanup("/fixture/retry"),
          );
          const batchStart = (await commands()).length;
          await projects.getByTestId("project-management-delete-selected").click();
          await dialog.getByText("Hidden Workspace", { exact: true }).waitFor();
          await dialog.getByText("Retry Workspace", { exact: true }).waitFor();
          assert.equal((await cleanupCalls()).length, 2);
          await permanentDelete.click();
          await dialog.getByText(/Fixture cleanup unavailable/).waitFor();
          await hidden.waitFor({ state: "hidden" });
          assert.ok((await state()).some(({ id }) => id === "retry-workspace"));
          assert.deepEqual(
            (await commands()).slice(batchStart).map(({ type, projectId }) => [type, projectId]),
            [["remove", "hidden-workspace"]],
          );

          await dialog.getByRole("button", { name: "Retry", exact: true }).click();
          await dialog.waitFor({ state: "hidden" });
          await cleanupRetry.waitFor({ state: "hidden" });
          await remote.waitFor();
          assert.deepEqual(
            (await commands()).slice(batchStart).map(({ type, projectId }) => [type, projectId]),
            [
              ["remove", "hidden-workspace"],
              ["remove", "retry-workspace"],
            ],
          );
          assert.deepEqual(
            (await cleanupCalls())
              .slice(2)
              .map(({ workspacePath }) => workspacePath)
              .sort(),
            ["/fixture/hidden", "/fixture/retry", "/fixture/retry"],
          );

          await openPermanentDeletion(projectRow(projects, "stale-workspace"));
          await page.evaluate(() =>
            globalThis.__settingsProjectManagement.replaceProjectInAnotherWindow(
              "stale-workspace",
              "replacement-workspace",
            ),
          );
          const afterExternalUpdate = await commands();
          const beforeStaleDelete = await cleanupCalls();
          await permanentDelete.click();
          await dialog.getByRole("button", { name: "Retry", exact: true }).waitFor();
          assert.deepEqual(await cleanupCalls(), beforeStaleDelete);
          assert.deepEqual(await commands(), afterExternalUpdate);
          assert.equal(
            (await state()).find(({ id }) => id === "replacement-workspace")?.primaryFolderPath,
            "/fixture/stale",
          );
          await dialog.getByRole("button", { name: "Close", exact: true }).click();
          await dialog.waitFor({ state: "hidden" });

          const history = () =>
            page.evaluate(() => globalThis.__settingsProjectManagement.history());
          const recentProjects = () =>
            page.evaluate(() => globalThis.__settingsProjectManagement.recentProjects());
          const localPrimaryMixed = projectRow(projects, "local-primary-mixed");
          assert.equal(await localPrimaryMixed.getAttribute("data-project-kind"), "mixed");
          await localPrimaryMixed.getByText("Sessions · 0", { exact: true }).waitFor();
          const beforeMixedDelete = await cleanupCalls();
          const localHistory = (await history()).filter(
            (entry) => entry.workspacePath === "/fixture/local-primary",
          );
          assert.equal(localHistory.length, 2);
          await openPermanentDeletion(localPrimaryMixed);
          await permanentDelete.click();
          await dialog.waitFor({ state: "detached" });
          await localPrimaryMixed.waitFor({ state: "hidden" });
          assert.equal((await commands()).at(-1).projectId, "local-primary-mixed");
          assert.deepEqual(await cleanupCalls(), beforeMixedDelete);
          assert.deepEqual(await recentProjects(), ["/fixture/local-primary"]);
          assert.deepEqual(
            (await history()).filter((entry) => entry.workspacePath === "/fixture/local-primary"),
            localHistory.filter((entry) => entry.workspacePurpose === "conversation"),
          );

          const localTwin = projectRow(projects, "offline-local-twin");
          const localBeforeOfflineDelete = (await state()).find(
            ({ id }) => id === "offline-local-twin",
          );
          const cleanupBeforeOfflineDelete = await cleanupCalls();
          const historyBeforeOfflineDelete = await history();
          const offlineNotice = projects.getByText(
            /Removed LCode records for offline projects.* · 1$/,
          );
          for (const [id, kind] of [
            ["offline-remote-twin", "remote"],
            ["offline-mixed-twin", "mixed"],
          ]) {
            const offlineRow = projectRow(projects, id);
            const target = (await state()).find((project) => project.id === id);
            assert.equal(await offlineRow.getAttribute("data-project-kind"), kind);
            assert.ok(
              (await history()).some(
                (entry) => entry.workspaceIdentity === target.workspaceIdentity,
              ),
            );
            await openPermanentDeletion(offlineRow);
            assert.equal(await offlineNotice.count(), 0);
            if (kind === "remote") {
              await dialog.getByRole("checkbox", { name: /Remove local records only/ }).click();
              await dialog.getByRole("button", { name: "Remove records", exact: true }).click();
            } else {
              await permanentDelete.click();
              await dialog
                .getByRole("status")
                .getByText(/Connecting to the remote workspace/)
                .waitFor();
              await page.evaluate(() => globalThis.finishReconnect());
            }
            await dialog.waitFor({ state: "detached" });
            await offlineRow.waitFor({ state: "hidden" });
            if (kind === "remote") {
              assert.equal(await page.evaluate(() => globalThis.reconnectKey), undefined);
              await projects.getByText(/Remote chats were kept/).waitFor();
            } else await offlineNotice.waitFor();
            assert.ok(
              !(await history()).some(
                (entry) => entry.workspaceIdentity === target.workspaceIdentity,
              ),
            );
            assert.equal((await commands()).at(-1).projectId, id);
            await localTwin.waitFor();
          }
          assert.deepEqual(await cleanupCalls(), cleanupBeforeOfflineDelete);
          assert.deepEqual(
            (await state()).find(({ id }) => id === "offline-local-twin"),
            localBeforeOfflineDelete,
          );
          assert.deepEqual(
            await history(),
            historyBeforeOfflineDelete.filter((entry) => entry.kind === "local"),
          );
          await openPermanentDeletion(remote);
          await permanentDelete.click();
          await page.waitForFunction(() => globalThis.reconnectKey?.includes("fixture-ssh"));
          await dialog.getByRole("button", { name: "Cancel deletion" }).click();
          await dialog.waitFor({ state: "detached" });
          await page.evaluate(() => globalThis.finishReconnect());
          await remote.getByText("Sessions · 0", { exact: true }).waitFor();
          assert.deepEqual(await cleanupCalls(), cleanupBeforeOfflineDelete);
          assert.ok((await state()).some(({ id }) => id === "remote-shared"));
          await openPermanentDeletion(remote);
          assert.equal(await dialog.getByRole("checkbox").count(), 0);
          await permanentDelete.click();
          await dialog.waitFor({ state: "detached" });
          await remote.waitFor({ state: "hidden" });
          assert.equal(await page.evaluate(() => globalThis.releasedBeforeClose), true);
          assert.equal(
            (await cleanupCalls()).at(-1).workspaceIdentity,
            beforeRemote.workspaceIdentity,
          );
          assert.deepEqual(errors, [], diagnostics());
        } finally {
          await page.close();
        }
      });
    }
  },
);
