import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "sidebar batches local LSP roots and shows live status independently from authorization",
  { timeout: 120000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(12000);
    page.setDefaultNavigationTimeout(45000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
    t.after(() => {
      if (errors.length) t.diagnostic(errors.join("\n"));
      if (diagnostics().includes("Internal server error")) t.diagnostic(diagnostics().slice(-4000));
    });

    const primary = "/fixture/repo";
    const secondary = "/fixture/backend";
    const base = {
      id: "project",
      name: "网站项目",
      revision: 1,
      primaryFolderPath: primary,
      sourceFolderPaths: [primary],
    };
    const combination = {
      ...base,
      id: "project-combination:full",
      name: "组合项目",
      baseProjectId: base.id,
      primaryMemberId: "main",
      sourceFolderPaths: [primary, secondary, "/fixture/excluded"],
      members: [
        { id: "main", path: primary, enabled: true, label: "网站" },
        { id: "api", path: secondary, enabled: true, label: "接口" },
        { id: "excluded", path: "/fixture/excluded", enabled: false, label: "已停用" },
      ].map((member) => ({ ...member, role: "", description: "" })),
    };
    await page.addInitScript(
      (settings) => localStorage.setItem("sidebar-fixture-projects", JSON.stringify(settings)),
      { localProjects: [base], projectDefinitions: { version: 1, projects: [base, combination] } },
    );
    const url = `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html`;
    await page.goto(`${url}?desktop`);
    const project = (name) => page.getByRole("button", { name, exact: true });
    const row = project(combination.name);
    const count = row.locator("[data-project-folder-count]");
    const icon = (parent) => parent.getByRole("img", { name: /语言服务器/ });
    const tools = icon(row);
    const single = icon(project(base.name));
    const remote = icon(project("远程服务"));
    const tooltip = page.getByRole("tooltip");
    const setStatuses = (...statuses) =>
      page.evaluate((items) => globalThis.__sidebarOrganization.setLspStatuses(items), statuses);
    const authorized = {
      workspacePath: primary,
      root: primary,
      enabled: true,
      trusted: true,
      running: false,
    };
    const untrusted = {
      workspacePath: secondary,
      root: secondary,
      enabled: true,
      trusted: false,
      running: false,
    };
    await count.waitFor();
    await tools.waitFor();
    await single.waitFor();
    assert.ok((await tools.boundingBox()).x > (await count.boundingBox()).x);
    assert.equal(await project(base.name).locator("[data-project-folder-count]").count(), 0);
    await page.waitForFunction(() =>
      globalThis.__sidebarOrganization.lspReads.some((paths) => paths.length === 2),
    );
    const reads = await page.evaluate(() => globalThis.__sidebarOrganization.lspReads);
    assert.deepEqual(reads.at(-1).sort(), [primary, secondary].sort());
    await setStatuses(authorized, untrusted);
    const expanded = await row.getAttribute("aria-expanded");
    await tools.hover();
    await tooltip.filter({ hasText: /网站.*已授权.*待命/ }).waitFor();
    const details = await tooltip.textContent();
    assert.ok(details.includes(primary) && details.includes(secondary));
    assert.match(details, /接口.*未授权/);
    assert.doesNotMatch(details, /已启动|已停用|excluded/);
    const color = (target) => target.evaluate((element) => getComputedStyle(element).color);
    const gray = await color(tools);
    assert.equal(await color(single), gray);

    await setStatuses(authorized, {
      ...untrusted,
      trusted: true,
      running: true,
      activeServers: ["typescript", "rust-analyzer"],
    });
    await tooltip.filter({ hasText: /接口.*已授权.*已启动.*typescript, rust-analyzer/ }).waitFor();
    assert.notEqual(await color(tools), gray);
    assert.equal(await color(single), gray);
    await tools.click();
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("lcode-settings-section-intent")),
      "languageServers",
    );
    assert.equal(await row.getAttribute("aria-expanded"), expanded);
    await setStatuses({ ...authorized, enabled: false }, { workspacePath: secondary });
    await row.hover();
    await tools.hover();
    await tooltip.filter({ hasText: /已授权.*已关闭.*接口.*未知/ }).waitFor();
    assert.equal(await color(tools), gray);
    await tools.dblclick();
    assert.equal(await row.getAttribute("aria-expanded"), expanded);
    assert.equal(await page.evaluate(() => globalThis.__sidebarOrganization.facts.drafts), 0);
    await count.click();
    await page.getByTestId("workspace-path-details").waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("workspace-path-details").waitFor({ state: "detached" });
    await count.focus();
    await page.keyboard.press("Tab");
    assert.equal(await tools.evaluate((el) => el === document.activeElement), true);
    await tooltip.filter({ hasText: /已关闭/ }).waitFor();
    await page.keyboard.press("Enter");
    assert.equal(await row.getAttribute("aria-expanded"), expanded);
    await page.keyboard.press("Escape");
    await tooltip.waitFor({ state: "detached" });

    await setStatuses({ ...authorized, running: true });
    await single.hover();
    await tooltip.filter({ hasText: /已启动/ }).waitFor();
    assert.notEqual(await color(single), gray);
    await remote.hover();
    const remoteDetails = tooltip.filter({ hasText: /远程目录/ });
    await remoteDetails.waitFor();
    await tooltip.filter({ hasText: /已启动/ }).waitFor({ state: "detached" });
    assert.doesNotMatch(await remoteDetails.textContent(), /已授权|已启动|example.invalid/);
    assert.equal(await color(remote), gray);
    await project("远程服务").getByText("远程服务", { exact: true }).hover();
    await tooltip.filter({ hasText: /example.invalid/ }).waitFor();
    await remoteDetails.waitFor({ state: "detached" });
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto(`${url}?desktop&english&theme=zai-light`);
    const english = row.getByRole("img", { name: "Language servers", exact: true });
    await english.hover();
    await tooltip.filter({ hasText: /Authorization unknown.*Runtime status unknown/ }).waitFor();
    await setStatuses(authorized, untrusted);
    await tooltip.filter({ hasText: /Authorized.*Standby.*Not authorized/ }).waitFor();
    const bounds = await page.locator("[data-slot=tooltip-content]").boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
    await page.goto(url);
    await count.waitFor();
    assert.equal(await tools.count(), 0);
    assert.deepEqual(await page.evaluate(() => globalThis.__sidebarOrganization.lspReads), []);
    assert.deepEqual(errors, []);
  },
);
