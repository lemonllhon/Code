import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "archiving a combination hides only its own active sidebar entries",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const base = {
      id: "project",
      name: "网站项目",
      revision: 1,
      primaryFolderPath: "/fixture/repo",
      sourceFolderPaths: ["/fixture/repo"],
    };
    const combination = {
      ...base,
      id: "project-combination:lifecycle",
      name: "共享目录组合",
      baseProjectId: base.id,
      sourceFolderPaths: [...base.sourceFolderPaths, "/fixture/backend"],
    };
    const workspace = { workspacePath: base.primaryFolderPath };
    const entries = [
      { kind: "project", ...workspace, localProjectId: combination.id },
      { kind: "task", workspace, taskId: "second" },
      { kind: "worktree", origin: workspace, bindingId: "tree-a" },
    ];
    const snapshot = {
      version: 1,
      revision: 1,
      sections: [{ id: "mixed", title: "混合归属", entries }],
      rootOrders: [],
      importedSources: [],
    };
    for (const touch of [false, true]) {
      await t.test(touch ? "touch" : "desktop", async (subtest) => {
        const page = await browser.newPage({
          viewport: { width: touch ? 390 : 1280, height: 1000 },
          isMobile: touch,
          hasTouch: touch,
        });
        subtest.after(() => page.close());
        page.setDefaultTimeout(12000);
        page.setDefaultNavigationTimeout(45000);
        await page.addInitScript(
          ({ base, combination, snapshot }) => {
            localStorage.setItem(
              "sidebar-fixture-projects",
              JSON.stringify({
                localProjects: [base],
                projectDefinitions: { version: 1, projects: [base, combination] },
              }),
            );
            localStorage.setItem("sidebar-fixture-organization", JSON.stringify(snapshot));
          },
          { base, combination, snapshot },
        );
        const params = new URLSearchParams({ sets: "", "combination-owner": combination.id });
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?${params}`,
        );
        const button = (name) => page.getByRole("button", { name, exact: true });
        const label = (name) => page.getByText(name, { exact: true });
        const row = button(combination.name);
        const owned = ["第二个项目会话", "置顶会话", "登录优化", "工作树主会话", "前后端登录联调"];
        await row.waitFor();
        for (const name of owned) await label(name).waitFor();
        if (touch) await row.getByLabel("更多", { exact: true }).tap();
        else await row.click({ button: "right" });
        await page.getByRole("menuitem", { name: "归档项目", exact: true }).click();
        await row.waitFor({ state: "detached" });
        const remaining = await page.locator("[data-testid=unified-sidebar-tree]").innerText();
        for (const name of owned) assert.ok(!remaining.includes(name), remaining);
        assert.equal(await label("tree-a").count(), 0);
        assert.equal(await label("repo").count(), 0);
        await button("混合归属").waitFor();
        await label("本地项目会话").waitFor();
        await label("远程项目会话").waitFor();
        const chooseFocus = async (name) => {
          const organize = page.getByTestId("sidebar-organize");
          const focus = page.getByRole("menuitem", { name: "显示内容", exact: true });
          if (touch) {
            await organize.tap();
            await focus.tap();
          } else {
            await organize.hover();
            await focus.hover();
          }
          await page.getByRole("menuitemradio", { name, exact: true }).click();
        };
        await chooseFocus("会话");
        await label("本地项目会话").waitFor();
        await label("远程项目会话").waitFor();
        for (const name of ["第二个项目会话", "置顶会话", "工作树主会话", "协作工作集会话"])
          assert.equal(await label(name).count(), 0, name);
        await button("混合归属").waitFor();
        await chooseFocus("全部");
        assert.deepEqual(
          await page.evaluate(() => globalThis.__sidebarOrganization.snapshot().sections),
          snapshot.sections,
        );
        const archive = page.getByTestId("sidebar-archive-toggle");
        await archive.click();
        await page
          .getByTestId(`archived-project-${combination.id}`)
          .getByRole("button", { name: "恢复项目", exact: true })
          .click();
        await page.getByRole("button", { name: "返回工作空间", exact: true }).click();
        await row.waitFor();
        for (const name of owned) await label(name).waitFor();
        assert.deepEqual(
          await page.evaluate(() => globalThis.__sidebarOrganization.snapshot().sections),
          snapshot.sections,
        );
      });
    }
  },
);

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
    const orphaned = page.getByText("第二个项目会话", { exact: true });
    await orphaned.waitFor({ timeout: 6000 });
    assert.equal(await orphaned.count(), 1);
    await orphaned.click();
    const orphanSelection = await page.evaluate(() => globalThis.__sidebarOrganization.facts);
    assert.equal(orphanSelection.selectedProjectId, combination.id);
    assert.equal(orphanSelection.selected, `${base.primaryFolderPath}:second:`);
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
