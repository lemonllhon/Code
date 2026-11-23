import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "saved sidebar owners open their own project editor after reload",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.setDefaultTimeout(12000);
    const base = {
      id: "project",
      name: "原主项目",
      revision: 3,
      primaryFolderPath: "/fixture/repo",
      sourceFolderPaths: ["/fixture/repo"],
    };
    const combination = {
      ...base,
      id: "project-combination:existing",
      name: "已有组合",
      revision: 1,
      baseProjectId: base.id,
      sourceFolderPaths: [...base.sourceFolderPaths, "/fixture/backend"],
    };
    await page.addInitScript(
      ({ base, combination }) => {
        const key = "sidebar-fixture-projects";
        if (!localStorage.getItem(key))
          localStorage.setItem(
            key,
            JSON.stringify({
              localProjects: [base],
              projectDefinitions: { version: 1, projects: [base, combination] },
            }),
          );
      },
      { base, combination },
    );
    const params = new URLSearchParams({ sets: "", "combination-owner": combination.id });
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?${params}`);
    await page.getByRole("button", { name: combination.name, exact: true }).waitFor();
    await page.reload();

    const editor = page.getByTestId("sidebar-project-editor");
    const choose = async (label, action) => {
      await page.getByText(label, { exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    };
    const open = (label) => choose(label, "编辑所属项目…");
    const assertOwner = async (label, project) => {
      await open(label);
      const name = editor.getByLabel("项目名称", { exact: true });
      assert.equal(await name.inputValue(), project.name, label);
      assert.deepEqual(
        await editor
          .locator("[data-project-member]")
          .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-project-member"))),
        project.sourceFolderPaths,
      );
      await editor.getByRole("button", { name: "取消", exact: true }).click();
      await editor.waitFor({ state: "detached" });
    };
    await assertOwner("本地项目会话", base);
    const combinationRow = page.getByRole("button", { name: combination.name, exact: true });
    if ((await combinationRow.getAttribute("aria-expanded")) !== "true")
      await combinationRow.click();
    await assertOwner("第二个项目会话", combination);
    await assertOwner("置顶会话", combination);
    await assertOwner("登录优化", combination);
    await assertOwner("前后端登录联调", combination);
    const workset = page.getByRole("button", { name: "前后端登录联调", exact: true });
    if ((await workset.getAttribute("aria-expanded")) !== "true") await workset.click();
    await assertOwner("协作工作集会话", combination);

    for (const label of ["本地项目会话", "置顶会话", "协作工作集会话"]) {
      await page.getByText(label, { exact: true }).click();
      const projectId = await page.evaluate(
        () => globalThis.__sidebarOrganization.facts.selectedProjectId,
      );
      assert.equal(projectId, label === "本地项目会话" ? undefined : combination.id, label);
    }

    await choose("登录优化", "新建空白会话");
    await choose("前后端登录联调", "在此新建会话…");
    const creates = await page.evaluate(() => globalThis.__sidebarOrganization.facts.creates);
    assert.deepEqual(
      creates.map(({ targetWorkspace }) => [
        targetWorkspace.workspacePath,
        targetWorkspace.localProjectId,
      ]),
      [
        [base.primaryFolderPath, combination.id],
        [base.primaryFolderPath, combination.id],
      ],
    );
    assert.equal(creates[0].worktree.bindingId, "tree-a");
    assert.ok(creates[1].executionSetId);

    const archive = page.getByTestId("sidebar-archive-toggle");
    await archive.click();
    await page.getByText("已归档会话", { exact: true }).click();
    const archivedSelection = await page.evaluate(() => globalThis.__sidebarOrganization.facts);
    assert.equal(archivedSelection.selected, `${base.primaryFolderPath}:archived:`);
    assert.equal(archivedSelection.selectedProjectId, combination.id);
    await archive.click();

    await page.evaluate((id) => {
      const settings = globalThis.__sidebarOrganization.settings();
      settings.projectDefinitions.projects = settings.projectDefinitions.projects.filter(
        (project) => project.id !== id,
      );
      localStorage.setItem("sidebar-fixture-projects", JSON.stringify(settings));
    }, combination.id);
    await page.reload();
    await page.getByRole("button", { name: base.name, exact: true }).waitFor();
    assert.equal(await combinationRow.count(), 0);
    await open("置顶会话");
    await editor
      .getByRole("alert")
      .getByText(/请从侧栏重新选择/)
      .waitFor();
    assert.equal(
      await editor.getByRole("button", { name: "保存", exact: true }).isDisabled(),
      true,
    );
  },
);
