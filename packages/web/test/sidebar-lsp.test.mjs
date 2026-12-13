import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "sidebar batches local LSP roots, distinguishes 3 visual states, toggles authorization on click, and opens settings from hover card",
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
    await page.goto(`${url}?desktop&theme=kraft`);
    const project = (name) => page.getByRole("button", { name, exact: true });
    const row = project(combination.name);
    const count = row.locator("[data-project-folder-count]");
    const localIcon = (parent) => parent.getByRole("button", { name: /语言服务器/ });
    const tools = localIcon(row);
    const single = localIcon(project(base.name));
    const remote = project("远程服务").getByRole("img", { name: /语言服务器/ });
    const tooltip = page.locator('[role="tooltip"]:not([data-state="closed"])');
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

    const color = (target) => target.evaluate((element) => getComputedStyle(element).color);

    // 1. Start both folders unauthorized & disabled -> inactive muted visual state
    await setStatuses(
      { workspacePath: primary, root: primary, enabled: false, trusted: false, running: false },
      { workspacePath: secondary, root: secondary, enabled: false, trusted: false, running: false },
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector('[aria-label^="语言服务器"]')
          ?.getAttribute("data-lsp-visual-state") === "inactive",
    );
    const mutedColor = await color(single);
    assert.equal(await single.getAttribute("data-lsp-visual-state"), "inactive");
    assert.equal(await single.getAttribute("aria-pressed"), "false");
    assert.equal(await color(remote), mutedColor);

    // 2. Click single-project icon ONCE while hovering: enables lsp.enabled + authorizes primary root,
    //    does NOT jump to Settings, keeps hover card open and flips icon to distinct authorized standby color!
    const singleExpanded = await project(base.name).getAttribute("aria-expanded");
    await single.hover();
    await tooltip.filter({ hasText: /未授权.*已关闭/ }).waitFor();
    assert.equal(await tooltip.getByTestId("sidebar-lsp-open-settings").count(), 1);
    await single.click();
    await tooltip.filter({ hasText: /已授权.*待命/ }).waitFor();
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("lcode-settings-section-intent")),
      null,
      "clicking sidebar LSP icon must toggle authorization directly instead of jumping to settings",
    );
    assert.equal(await project(base.name).getAttribute("aria-expanded"), singleExpanded);
    assert.equal(await single.getAttribute("data-lsp-visual-state"), "authorized");
    assert.equal(await single.getAttribute("aria-pressed"), "true");
    const authorizedColor = await color(single);
    assert.notEqual(
      authorizedColor,
      mutedColor,
      "authorized standby icon must be visually distinct from unauthorized muted icon",
    );

    // 3. Click single-project icon AGAIN: revokes authorization for primary root and restores muted state!
    await single.click();
    await tooltip.filter({ hasText: /未授权.*未启动/ }).waitFor();
    assert.equal(await single.getAttribute("data-lsp-visual-state"), "inactive");
    assert.equal(await single.getAttribute("aria-pressed"), "false");
    assert.equal(await color(single), mutedColor);

    // 4. Combination project partial authorization -> running green state -> click toggles all members
    await setStatuses(authorized, untrusted);
    const expanded = await row.getAttribute("aria-expanded");
    await tools.hover();
    await tooltip.filter({ hasText: /网站.*已授权.*待命/ }).waitFor();
    const details = await tooltip.textContent();
    assert.ok(details.includes(primary) && details.includes(secondary));
    assert.match(details, /接口.*未授权/);
    assert.doesNotMatch(details, /已启动|已停用|excluded/);
    assert.equal(await tools.getAttribute("data-lsp-visual-state"), "authorized");
    assert.equal(await tools.getAttribute("aria-pressed"), "false");
    assert.equal(await color(tools), authorizedColor);

    // Running state has distinct green color (different from both muted AND authorized standby blue)
    await setStatuses(authorized, {
      ...untrusted,
      trusted: true,
      running: true,
      activeServers: ["typescript", "rust-analyzer"],
    });
    await tooltip.filter({ hasText: /接口.*已授权.*已启动.*typescript, rust-analyzer/ }).waitFor();
    assert.equal(await tools.getAttribute("data-lsp-visual-state"), "running");
    assert.equal(await tools.getAttribute("aria-pressed"), "true");
    const runningColor = await color(tools);
    assert.notEqual(runningColor, mutedColor);
    assert.notEqual(runningColor, authorizedColor);

    // Clicking running/authorized combination icon revokes all local members of that combination project
    await tools.click();
    await tooltip.filter({ hasText: /网站.*未授权.*接口.*未授权/ }).waitFor();
    assert.equal(await tools.getAttribute("data-lsp-visual-state"), "inactive");
    assert.equal(await color(tools), mutedColor);

    // Clicking again authorizes all local members of the combination project
    await tools.click();
    await tooltip.filter({ hasText: /网站.*已授权.*待命.*接口.*已授权.*待命/ }).waitFor();
    assert.equal(await tools.getAttribute("data-lsp-visual-state"), "authorized");
    assert.equal(await tools.getAttribute("aria-pressed"), "true");

    // 5. Move mouse from icon into hover card and click "设置" button -> binds target project & enters Language Servers settings!
    const settingsBtn = page
      .locator("[data-slot=tooltip-content]")
      .getByTestId("sidebar-lsp-open-settings");
    await settingsBtn.hover();
    await settingsBtn.click();
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("lcode-settings-section-intent")),
      "languageServers",
    );
    const tabState = await page.evaluate(() => globalThis.__sidebarOrganization.tabState());
    const settingsTab = tabState.tabs.find((item) => item.kind === "settings");
    assert.ok(settingsTab, "clicking hover settings entry must open settings tab");
    const returnTab = tabState.tabs.find((item) => item.id === settingsTab.returnWorkspaceTabId);
    assert.equal(returnTab?.localProjectId, combination.id);
    assert.equal(await row.getAttribute("aria-expanded"), expanded);

    // 6. Globally disabled + unknown member, double-click isolation, keyboard Enter toggle & Escape dismiss
    await setStatuses({ ...authorized, enabled: false }, { workspacePath: secondary });
    await row.hover();
    await tools.hover();
    await tooltip.filter({ hasText: /已授权.*已关闭.*接口.*未知/ }).waitFor();
    assert.equal(await color(tools), mutedColor);
    await tools.dblclick();
    assert.equal(await row.getAttribute("aria-expanded"), expanded);
    assert.equal(await page.evaluate(() => globalThis.__sidebarOrganization.facts.drafts), 0);

    await setStatuses({ ...authorized, enabled: false }, { workspacePath: secondary });
    await count.click();
    await page.getByTestId("workspace-path-details").waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("workspace-path-details").waitFor({ state: "detached" });
    await count.focus();
    await page.keyboard.press("Tab");
    assert.equal(await tools.evaluate((el) => el === document.activeElement), true);
    await tooltip.filter({ hasText: /已关闭/ }).waitFor();
    await page.keyboard.press("Enter");
    await tooltip.filter({ hasText: /网站.*已授权.*待命/ }).waitFor();
    assert.equal(await row.getAttribute("aria-expanded"), expanded);
    await page.keyboard.press("Escape");
    await tooltip.waitFor({ state: "detached" });

    // 7. Remote project keeps role="img", no settings button or toggle action, and cross-row hover remains smooth
    await setStatuses({ ...authorized, running: true });
    await single.hover();
    await tooltip.filter({ hasText: /已启动/ }).waitFor();
    assert.equal(await color(single), runningColor);
    await remote.hover();
    const remoteDetails = tooltip.filter({ hasText: /远程目录/ });
    await remoteDetails.waitFor();
    await tooltip.filter({ hasText: /已启动/ }).waitFor({ state: "detached" });
    assert.equal(await remoteDetails.getByTestId("sidebar-lsp-open-settings").count(), 0);
    assert.doesNotMatch(await remoteDetails.textContent(), /已授权|已启动|example.invalid/);
    assert.equal(await color(remote), mutedColor);
    await project("远程服务").getByText("远程服务", { exact: true }).hover();
    await tooltip.filter({ hasText: /example.invalid/ }).waitFor();
    await remoteDetails.waitFor({ state: "detached" });

    // 8. Narrow viewport + English localization + non-desktop hidden check
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto(`${url}?desktop&english&theme=zai-light`);
    const english = row.getByRole("button", { name: /^Language servers/ });
    await english.hover();
    await tooltip.filter({ hasText: /Authorization unknown.*Runtime status unknown/ }).waitFor();
    await setStatuses(authorized, untrusted);
    await tooltip.filter({ hasText: /Authorized.*Standby.*Not authorized/ }).waitFor();
    assert.equal(
      await page
        .locator("[data-slot=tooltip-content]")
        .getByRole("button", { name: "Open language server settings" })
        .count(),
      1,
    );
    const bounds = await page.locator("[data-slot=tooltip-content]").boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
    await page.goto(url);
    await count.waitFor();
    assert.equal(await tools.count(), 0);
    assert.deepEqual(await page.evaluate(() => globalThis.__sidebarOrganization.lspReads), []);
    assert.deepEqual(errors, []);
  },
);
