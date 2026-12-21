import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "sidebar batches local LSP roots, renders theme-adaptive 4-state CodeXml icon, supports per-member hover switches & whole-project click toggle",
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
      name: "组合项目超长名称示例",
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
    const localIcon = (parent) => parent.getByRole("button", { name: /^语言服务器/ });
    const tools = localIcon(row);
    const single = localIcon(project(base.name));
    const remote = project("远程服务").getByRole("img", { name: /^语言服务器/ });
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
    const idleToolsBox = await tools.boundingBox();
    const idleSingleBox = await single.boundingBox();
    const countBox = await count.boundingBox();
    assert.ok(idleToolsBox.x > countBox.x);
    assert.ok(
      Math.abs(idleToolsBox.x - idleSingleBox.x) <= 1,
      `idle LSP icons must align vertically across different project name lengths (${idleToolsBox.x} vs ${idleSingleBox.x})`,
    );
    assert.equal(await project(base.name).locator("[data-project-folder-count]").count(), 0);
    // 项目新建群聊入口位于新建任务与语言服务器之间，分别核对顺序和 gap-1，避免误判图标偏移。
    const newGroup = (parent) =>
      parent.getByRole("button", { name: "为该项目新建群聊", exact: true });
    async function checkTrailingActions(parent, newTask, languageServers) {
      const group = await newGroup(parent).boundingBox();
      assert.ok(group, "each local project should expose its new group button");
      for (const [left, right] of [
        [newTask, group],
        [group, languageServers],
      ]) {
        const gap = right.x - left.x - left.width;
        assert.ok(
          Math.abs(gap - 4) <= 1,
          `expected adjacent sidebar actions with gap-1, got ${gap}px`,
        );
      }
    }
    // 悬停项目标题展开操作区后，LSP 图标固定位于所有操作按钮之后（最右端），横向位置零位移且与空闲态/远端断连态严格对齐。
    await project(base.name).getByText(base.name, { exact: true }).hover();
    const singleMore = project(base.name).getByRole("button", { name: "更多", exact: true });
    await singleMore.waitFor();
    const singleNewThread = project(base.name).getByRole("button", {
      name: "新建任务",
      exact: true,
    });
    await singleNewThread.waitFor();
    const hoveredSingleBox = await single.boundingBox();
    const singleNewThreadBox = await singleNewThread.boundingBox();
    assert.ok(
      Math.abs(hoveredSingleBox.x - idleSingleBox.x) <= 1,
      `single LSP icon must stay pinned at the far right edge on hover (${idleSingleBox.x} -> ${hoveredSingleBox.x})`,
    );
    await checkTrailingActions(project(base.name), singleNewThreadBox, hoveredSingleBox);
    await row.getByText(combination.name, { exact: true }).hover();
    const comboMore = row.getByRole("button", { name: "更多", exact: true });
    await comboMore.waitFor();
    const comboNewThread = row.getByRole("button", { name: "新建任务", exact: true });
    await comboNewThread.waitFor();
    const hoveredToolsBox = await tools.boundingBox();
    const comboNewThreadBox = await comboNewThread.boundingBox();
    assert.ok(
      Math.abs(hoveredToolsBox.x - idleToolsBox.x) <= 1,
      `combo LSP icon must stay pinned at the far right edge on hover (${idleToolsBox.x} -> ${hoveredToolsBox.x})`,
    );
    await checkTrailingActions(row, comboNewThreadBox, hoveredToolsBox);
    assert.ok(
      Math.abs(hoveredToolsBox.x - hoveredSingleBox.x) <= 1,
      `hovered LSP icons must stay aligned in one rightmost column (${hoveredToolsBox.x} vs ${hoveredSingleBox.x})`,
    );
    // 远端项目断连显示「重新连接」按钮时，LSP 图标依然固定在最右端且与本机项目同一纵列对齐。
    await page.evaluate(() => globalThis.__sidebarOrganization.offline());
    const reconnectBtn = project("远程服务").getByRole("button", { name: "重新连接", exact: true });
    await reconnectBtn.waitFor();
    const disconnectedRemoteBox = await remote.boundingBox();
    const reconnectBox = await reconnectBtn.boundingBox();
    assert.ok(
      reconnectBox.x + reconnectBox.width <= disconnectedRemoteBox.x &&
        Math.abs(disconnectedRemoteBox.x - idleSingleBox.x) <= 1,
      `disconnected remote LSP icon must sit after reconnect and align with local column (${reconnectBox.x}+${reconnectBox.width}, remote=${disconnectedRemoteBox.x}, local=${idleSingleBox.x})`,
    );
    await page.evaluate(() => globalThis.__sidebarOrganization.online());
    await reconnectBtn.waitFor({ state: "detached" });
    // 移走指针恢复空闲态，再直接悬停右侧 LSP 图标：图标位置必须保持静止，不被操作按钮推离光标。
    await page.mouse.move(0, 0);
    await singleMore.waitFor({ state: "detached" });
    await comboMore.waitFor({ state: "detached" });
    await page.waitForFunction(() =>
      globalThis.__sidebarOrganization.lspReads.some((paths) => paths.length === 2),
    );
    const reads = await page.evaluate(() => globalThis.__sidebarOrganization.lspReads);
    assert.deepEqual(reads.at(-1).sort(), [primary, secondary].sort());

    const color = (target) => target.evaluate((element) => getComputedStyle(element).color);

    // 1. Inactive state (0/N)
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
    const kraftMutedColor = await color(single);
    assert.equal(await single.getAttribute("data-lsp-visual-state"), "inactive");
    assert.equal(await single.getAttribute("aria-pressed"), "false");
    assert.equal(await color(remote), kraftMutedColor);

    // 2. Single-project click 1 enables authorization (Kraft brand color), click 2 revokes
    const singleExpanded = await project(base.name).getAttribute("aria-expanded");
    const singleBoxBeforeDirectHover = await single.boundingBox();
    await single.hover();
    await tooltip.filter({ hasText: /未授权.*已关闭/ }).waitFor();
    const singleBoxDuringDirectHover = await single.boundingBox();
    assert.ok(
      Math.abs(singleBoxDuringDirectHover.x - singleBoxBeforeDirectHover.x) <= 1,
      `direct hover on LSP icon must not shift it away (${singleBoxBeforeDirectHover.x} -> ${singleBoxDuringDirectHover.x})`,
    );
    await single.click();
    await tooltip.filter({ hasText: /已授权.*待命/ }).waitFor();
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("lcode-settings-section-intent")),
      null,
    );
    assert.equal(await project(base.name).getAttribute("aria-expanded"), singleExpanded);
    assert.equal(await single.getAttribute("data-lsp-visual-state"), "authorized");
    assert.equal(await single.getAttribute("aria-pressed"), "true");
    const kraftAuthorizedColor = await color(single);
    assert.notEqual(kraftAuthorizedColor, kraftMutedColor);

    await single.click();
    await tooltip.filter({ hasText: /未授权.*未启动/ }).waitFor();
    assert.equal(await single.getAttribute("data-lsp-visual-state"), "inactive");
    assert.equal(await single.getAttribute("aria-pressed"), "false");

    // 3. Combination project: granular per-member switch in hover card enters distinct "partial" (1/2) state!
    const expanded = await row.getAttribute("aria-expanded");
    await tools.hover();
    await tooltip.filter({ hasText: /0\/2 已开启/ }).waitFor();
    const apiSwitch = tooltip.getByTestId("sidebar-lsp-member-switch-api");
    await apiSwitch.click();
    await tooltip.filter({ hasText: /1\/2 已开启/ }).waitFor();
    assert.equal(await tools.getAttribute("data-lsp-visual-state"), "partial");
    assert.equal(await tools.getAttribute("aria-pressed"), "false");
    const kraftPartialColor = await color(tools);
    assert.notEqual(kraftPartialColor, kraftMutedColor);
    assert.notEqual(kraftPartialColor, kraftAuthorizedColor);
    const details = await tooltip.textContent();
    assert.ok(details.includes(primary) && details.includes(secondary));
    assert.match(details, /网站.*未授权.*接口.*已授权.*待命/);
    assert.doesNotMatch(details, /已停用|excluded/);

    // Clicking "全部开启" inside hover card enables remaining member -> transitions partial (1/2) -> authorized (2/2)!
    await tooltip.getByTestId("sidebar-lsp-toggle-all").click();
    await tooltip.filter({ hasText: /2\/2 已开启/ }).waitFor();
    assert.equal(await tools.getAttribute("data-lsp-visual-state"), "authorized");
    assert.equal(await tools.getAttribute("aria-pressed"), "true");
    assert.equal(await color(tools), kraftAuthorizedColor);

    // 4. Live running state (4th state) has distinct theme-success color
    await setStatuses(authorized, {
      ...untrusted,
      trusted: true,
      running: true,
      activeServers: ["typescript", "rust-analyzer"],
    });
    await tooltip.filter({ hasText: /接口.*已授权.*已启动.*typescript, rust-analyzer/ }).waitFor();
    assert.equal(await tools.getAttribute("data-lsp-visual-state"), "running");
    const kraftRunningColor = await color(tools);
    assert.notEqual(kraftRunningColor, kraftMutedColor);
    assert.notEqual(kraftRunningColor, kraftAuthorizedColor);
    assert.notEqual(kraftRunningColor, kraftPartialColor);

    // 5. Move into hover card and click "设置" -> binds combination project & opens Language Servers settings
    const settingsBtn = tooltip.getByTestId("sidebar-lsp-open-settings");
    await settingsBtn.hover();
    await settingsBtn.click();
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem("lcode-settings-section-intent")),
      "languageServers",
    );
    const tabState = await page.evaluate(() => globalThis.__sidebarOrganization.tabState());
    const settingsTab = tabState.tabs.find((item) => item.kind === "settings");
    assert.ok(settingsTab);
    const returnTab = tabState.tabs.find((item) => item.id === settingsTab.returnWorkspaceTabId);
    assert.equal(returnTab?.localProjectId, combination.id);
    assert.equal(await row.getAttribute("aria-expanded"), expanded);

    // 6. Double-click isolation, keyboard Enter toggle, and remote project isolation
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
    assert.equal(
      await row
        .getByRole("button", { name: "更多", exact: true })
        .evaluate((el) => el === document.activeElement),
      true,
    );
    await row.getByRole("button", { name: "新建任务", exact: true }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await newGroup(row).evaluate((el) => el === document.activeElement), true);
    await page.keyboard.press("Tab");
    assert.equal(await tools.evaluate((el) => el === document.activeElement), true);
    await tooltip.filter({ hasText: /已关闭/ }).waitFor();
    await page.keyboard.press("Enter");
    await tooltip.filter({ hasText: /网站.*已授权.*待命/ }).waitFor();
    assert.equal(await row.getAttribute("aria-expanded"), expanded);
    await page.keyboard.press("Escape");
    await tooltip.waitFor({ state: "detached" });
    assert.equal(await tools.evaluate((el) => el === document.activeElement), true);

    // 6b. Sidebar batch authorization partial failure & single-member failure report explicit feedback
    await setStatuses(
      { workspacePath: primary, root: primary, enabled: true, trusted: false, running: false },
      { workspacePath: secondary, root: secondary, enabled: true, trusted: false, running: false },
    );
    await page.evaluate(
      (target) => globalThis.__sidebarOrganization.failNextLspUpdate(target, "busy"),
      secondary,
    );
    await tools.click();
    const partialAlert = tooltip.getByTestId("sidebar-lsp-feedback");
    await partialAlert.waitFor();
    assert.match(await partialAlert.textContent(), /已更新 1\/2 个目录.*接口.*另一项操作尚未完成/);
    assert.equal(await tools.getAttribute("data-lsp-visual-state"), "partial");

    await page.evaluate(
      (target) => globalThis.__sidebarOrganization.failNextLspUpdate(target, "conflict"),
      primary,
    );
    await tooltip.getByTestId("sidebar-lsp-member-switch-main").click();
    await partialAlert.filter({ hasText: /更新 网站 失败.*配置已在其他位置更改/ }).waitFor();
    await page.keyboard.press("Escape");
    await tooltip.waitFor({ state: "detached" });

    await remote.hover();
    const remoteDetails = tooltip.filter({ hasText: /远程目录/ });
    await remoteDetails.waitFor();
    assert.equal(await remoteDetails.getByTestId("sidebar-lsp-open-settings").count(), 0);
    assert.equal(await remote.getAttribute("data-lsp-visual-state"), "inactive");
    await project("远程服务").getByText("远程服务", { exact: true }).hover();
    assert.equal(await color(remote), kraftMutedColor);

    // 7. Theme reactivity proof: switching from Kraft Parchment to Night Black / Botanical Gray changes authorized & partial colors!
    await page.setViewportSize({ width: 390, height: 720 });
    await page.goto(`${url}?desktop&english&theme=zai-light`);
    const english = row.getByRole("button", { name: /^Language servers/ });
    const englishSingle = project(base.name).getByRole("button", { name: /^Language servers/ });
    await english.hover();
    await setStatuses(authorized, untrusted);
    await tooltip
      .filter({ hasText: /1\/2 enabled.*Authorized.*Standby.*Not authorized/ })
      .waitFor();
    assert.equal(await english.getAttribute("data-lsp-visual-state"), "partial");
    assert.equal(await englishSingle.getAttribute("data-lsp-visual-state"), "authorized");
    const zaiLightAuthorizedColor = await color(englishSingle);
    const zaiLightPartialColor = await color(english);
    assert.notEqual(
      zaiLightAuthorizedColor,
      kraftAuthorizedColor,
      "authorized icon color must follow theme palette rather than staying fixed across themes",
    );
    assert.notEqual(
      zaiLightPartialColor,
      kraftPartialColor,
      "partial icon color must follow theme warning palette",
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
