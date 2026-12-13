import assert from "node:assert/strict";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

export async function runLspSettingsCases(t) {
  const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
  const errors = [];
  async function open(flags, english = false) {
    const page = await browser.newPage({
      viewport: { width: english ? 390 : 1280, height: 980 },
    });
    t.after(() => page.close());
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(15_000);
    const query = `lsp&lang=${english ? "en" : "zh"}&theme=${english ? "zai-light" : "zai-dark"}&${flags}`;
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/settings-entry.html?${query}`);
    await page.getByTestId("task-settings-button").click();
    const entry = page.getByRole("button", {
      name: english ? "Language servers" : "语言服务器",
      exact: true,
    });
    await entry.click();
    assert.equal(await entry.getAttribute("aria-current"), "page");
    return page.getByTestId("lsp-settings");
  }
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const row = (panel, id) => panel.getByTestId(`lsp-server-${id}`);
  const tab = (panel, id) => panel.getByTestId(`lsp-tab-${id}`);
  const updates = (panel) =>
    panel.page().evaluate(() => Number(document.body.dataset.lspUpdates ?? 0));
  const lastPackage = (panel) => panel.page().evaluate(() => document.body.dataset.lspPackage);
  const lastDependency = (panel) =>
    panel.page().evaluate(() => JSON.parse(document.body.dataset.lspDependency ?? "null"));
  const autoFetch = (panel, english = false) =>
    panel.getByRole("switch", {
      name: english ? "Automatically fetch project dependencies" : "自动获取项目依赖",
      exact: true,
    });
  async function checkNoManifest(panel) {
    assert.equal(await panel.getByRole("combobox").count(), 0);
    assert.equal(
      await panel.getByRole("button", { name: /^(获取项目依赖|Fetch dependencies)$/ }).count(),
      0,
    );
    assert.doesNotMatch(
      await panel.innerText(),
      /Cargo\.toml|选择 Cargo 清单|Select a Cargo manifest/,
    );
  }
  async function confirm(panel, name) {
    const dialog = panel.page().getByRole("dialog");
    await button(dialog, name).click();
    await dialog.waitFor({ state: "hidden" });
  }
  async function checkWidth(panel) {
    assert.equal(
      await panel.evaluate((element) => {
        const { left, right } = element.getBoundingClientRect();
        return (
          element.scrollWidth <= element.clientWidth &&
          right <= innerWidth &&
          [...element.querySelectorAll("button, li")].every((node) => {
            const rect = node.getBoundingClientRect();
            // Switch 的绝对定位伪元素扩展了点击区，不属于按钮文案溢出。
            return (
              rect.left >= left &&
              rect.right <= right &&
              (node.matches('[role="switch"]') || node.scrollWidth <= node.clientWidth + 1)
            );
          })
        );
      }),
      true,
    );
  }
  const members = await open("combination&members&ready");
  await tab(members, "projects").click();
  await members.getByText("/fixture/canonical-workspace").waitFor();
  await members.getByText("/fixture/sdk").waitFor();
  assert.equal(await updates(members), 0);
  await button(members, "授权").click();
  await button(members, "撤销授权").nth(1).waitFor();
  assert.equal(await updates(members), 1);
  assert.equal(await members.getByRole("combobox").count(), 0);

  // Multi-project overview: collapsible cards, batch toggle while collapsed, and cross-project built-in availability
  const multi = await open("combination&multiProjects&ready");
  await row(multi, "typescript").getByText("可用", { exact: true }).waitFor();
  await tab(multi, "projects").click();
  const overview = multi.getByTestId("lsp-projects-overview");
  await overview.waitFor();
  const lcodeToggle = overview.getByTestId("lsp-project-toggle-project-combination:fixture");
  const pluginsCard = overview.getByTestId("lsp-project-card-project-combination:plugins");
  const pluginsToggle = overview.getByTestId("lsp-project-toggle-project-combination:plugins");
  const chromiumCard = overview.getByTestId("lsp-project-card-proj-chromium");
  const chromiumToggle = overview.getByTestId("lsp-project-toggle-proj-chromium");
  assert.equal(await lcodeToggle.getAttribute("aria-expanded"), "false");
  assert.equal(await pluginsToggle.getAttribute("aria-expanded"), "false");
  assert.equal(await chromiumToggle.getAttribute("aria-expanded"), "false");
  assert.equal(
    await pluginsCard
      .getByTestId("lsp-project-member-project-combination:plugins-m-plugins")
      .count(),
    0,
  );
  await pluginsCard.getByText(/部分开启 \(1\/3\)/).waitFor();
  await chromiumCard.getByText(/0\/1 已开启/).waitFor();
  await chromiumCard.getByTestId("lsp-project-batch-proj-chromium").click();
  await chromiumCard.getByText(/1\/1 已开启/).waitFor();
  await pluginsToggle.click();
  assert.equal(await pluginsToggle.getAttribute("aria-expanded"), "true");
  assert.equal(await chromiumToggle.getAttribute("aria-expanded"), "false");
  await pluginsCard.getByText("多项目共用").waitFor();
  await pluginsCard.getByTestId("lsp-project-member-project-combination:plugins-m-plugins").click();
  await pluginsCard.getByText(/部分开启 \(2\/3\)/).waitFor();
  await multi.getByTestId("lsp-projects-toggle-all").click();
  assert.equal(await lcodeToggle.getAttribute("aria-expanded"), "true");
  assert.equal(await chromiumToggle.getAttribute("aria-expanded"), "true");
  await multi.getByTestId("lsp-projects-toggle-all").click();
  assert.equal(await pluginsToggle.getAttribute("aria-expanded"), "false");
  // Turn off current project (Lcode -> 0/2) while other projects stay authorized: built-in stays Available!
  const lcodeCard = overview.getByTestId("lsp-project-card-project-combination:fixture");
  await overview.getByTestId("lsp-project-batch-project-combination:fixture").click();
  await lcodeCard.getByText(/2\/2 已开启/).waitFor();
  await overview.getByTestId("lsp-project-batch-project-combination:fixture").click();
  await lcodeCard.getByText(/0\/2 已开启/).waitFor();
  await pluginsCard.getByText(/部分开启 \(1\/3\)/).waitFor();
  await tab(multi, "builtIn").click();
  await row(multi, "typescript").getByText("可用", { exact: true }).waitFor();
  await row(multi, "react").getByText("可用", { exact: true }).waitFor();
  assert.equal(await multi.getByTestId("lsp-goto-projects").count(), 0);
  // Turn off all remaining authorized folders across Plugins and CompileChromium: built-in transitions to Not authorized!
  await tab(multi, "projects").click();
  await pluginsToggle.click();
  await pluginsCard.getByTestId("lsp-project-member-project-combination:plugins-m-plugins").click();
  await pluginsCard.getByText(/0\/3 已开启/).waitFor();
  await chromiumCard.getByTestId("lsp-project-batch-proj-chromium").click();
  await chromiumCard.getByText(/0\/1 已开启/).waitFor();
  await tab(multi, "builtIn").click();
  await row(multi, "typescript").getByText("未授权", { exact: true }).waitFor();
  await row(multi, "react").getByText("未授权", { exact: true }).waitFor();
  await multi.getByTestId("lsp-goto-projects").click();
  await overview.waitFor();
  await checkWidth(multi);
  for (const english of [false, true]) {
    const panel = await open(english ? "fail&holdInstall" : "combination&holdInstall", english);
    const refresh = button(panel, english ? "Refresh" : "刷新");
    if (english) {
      await panel.getByRole("alert").waitFor();
      await refresh.click();
    }
    const ts = row(panel, "typescript");
    const react = row(panel, "react");
    const go = row(panel, "gopls");
    const java = row(panel, "jdtls");
    const csharp = row(panel, "csharp-ls");
    const rust = row(panel, "rust-analyzer");
    const dart = row(panel, "dart");
    const dartSwitch = dart.getByRole("switch", { name: "Dart / Flutter" });
    const reactSwitch = react.getByRole("switch", { name: "React (JSX / TSX)" });
    const auto = autoFetch(panel, english);
    const retry = button(panel, english ? "Retry fetch" : "重试获取");
    await go.getByText(english ? /Missing dependency/ : /缺少依赖/).waitFor();
    assert.equal(await panel.getByRole("listitem").count(), 8);
    assert.equal(await reactSwitch.isChecked(), true);
    assert.doesNotMatch(
      await panel.innerText(),
      /unknown-id|配置服务器|添加服务器|Configure servers|Add server/,
    );
    assert.equal(await panel.getByRole("textbox").count(), 0);
    assert.equal(await updates(panel), 0);
    const toggle = panel.getByRole("switch", {
      name: english ? "Enable language servers" : "启用语言服务器",
      exact: true,
    });
    assert.equal(await toggle.isChecked(), false);
    const goToggle = go.getByRole("switch");
    assert.equal(await goToggle.isChecked(), true);
    await goToggle.click();
    await go.locator('[role="switch"][aria-checked="false"]').waitFor();
    assert.equal(await toggle.isChecked(), false);
    assert.equal(await ts.getByRole("switch").isChecked(), true);
    await toggle.click();
    await ts.getByText(english ? "Not authorized" : "未授权", { exact: true }).waitFor();
    await panel.getByTestId("lsp-goto-projects").click();
    await panel.getByText("/fixture/canonical-workspace").waitFor();
    const grant = button(panel, english ? "Authorize" : "授权");
    await grant.click();
    await button(panel, english ? "Revoke" : "撤销授权").waitFor();
    await tab(panel, "builtIn").click();
    await ts.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await react.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await reactSwitch.click();
    await react.getByText(english ? "Disabled" : "已关闭", { exact: true }).waitFor();
    await ts.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await reactSwitch.click();
    await react.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await rust.getByRole("switch").click();
    await rust.getByText(english ? "Disabled" : "已关闭", { exact: true }).waitFor();
    await rust.getByRole("switch").click();
    await rust.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await toggle.click();
    await ts.getByText(english ? "Disabled" : "已关闭", { exact: true }).waitFor();
    await toggle.click();
    await ts.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await refresh.click();
    await go.getByText(english ? /Missing dependency/ : /缺少依赖/).waitFor();
    await tab(panel, "runtime").click();
    assert.equal(await auto.isChecked(), false);
    assert.equal(await auto.isEnabled(), true);
    assert.equal(await retry.count(), 0);
    await checkNoManifest(panel);
    await button(panel, english ? "Reload servers" : "热更新").click();
    await panel.getByText(english ? /Reload requested/ : /已请求热更新/).waitFor();
    await tab(panel, "builtIn").click();
    assert.equal(await goToggle.isChecked(), false);
    await goToggle.click();
    await go.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await tab(panel, "runtime").click();
    const beforeFetch = await updates(panel);
    const target = { workspacePath: "/fixture/file-project", root: "/fixture/canonical-workspace" };
    await checkWidth(panel);
    if (!english) await panel.page().setViewportSize({ width: 390, height: 980 });
    await auto.click();
    const dialog = panel.page().getByRole("dialog");
    const warning = await dialog.innerText();
    const notice = english
      ? "Only for authorized projects on this device. If the offline check fails, dependencies may be downloaded without confirmation in chat."
      : "仅限本机已授权项目。离线检查失败时可能联网下载依赖，无需在会话中确认。";
    assert.equal(await dialog.getByText(notice, { exact: true }).count(), 1);
    assert.doesNotMatch(warning, /Cargo\.(?:toml|lock)/);
    await checkWidth(dialog);
    assert.equal(await updates(panel), beforeFetch);
    await confirm(panel, english ? "Cancel" : "取消");
    assert.equal(await updates(panel), beforeFetch);
    assert.equal(await auto.isChecked(), false);
    await auto.click();
    await confirm(panel, english ? "Enable" : "开启");
    const status = panel.getByRole("status");
    await status
      .filter({ hasText: english ? /Checking dependencies offline/ : /正在离线检查依赖/ })
      .waitFor();
    assert.equal(await auto.isChecked(), true);
    assert.equal(await retry.count(), 0);
    assert.deepEqual(await lastDependency(panel), {
      ...target,
      kind: "autoFetchDependencies",
      value: true,
      confirmed: true,
    });
    await refresh.click();
    await status
      .filter({ hasText: english ? /Fetching dependencies/ : /正在获取项目依赖/ })
      .waitFor();
    assert.equal(await retry.count(), 0);
    await refresh.click();
    await panel
      .getByRole("alert")
      .filter({ hasText: english ? /Could not fetch dependencies/ : /获取项目依赖失败/ })
      .waitFor();
    assert.equal(await updates(panel), beforeFetch + 1);
    await checkWidth(panel);
    await retry.click();
    await status.filter({ hasText: english ? /Dependencies ready/ : /项目依赖已就绪/ }).waitFor();
    assert.deepEqual(await lastDependency(panel), { ...target, kind: "retryDependencies" });
    assert.equal(await auto.isChecked(), true);
    assert.equal(await retry.count(), 0);
    assert.equal(await updates(panel), beforeFetch + 2);
    await auto.click();
    await status.waitFor({ state: "detached" });
    assert.equal(await dialog.count(), 0);
    assert.equal(await auto.isChecked(), false);
    assert.equal(await toggle.isChecked(), true);
    assert.equal(await updates(panel), beforeFetch + 3);
    assert.deepEqual(await lastDependency(panel), {
      ...target,
      kind: "autoFetchDependencies",
      value: false,
    });
    await tab(panel, "optional").click();
    assert.equal(await panel.getByRole("listitem").count(), 3);
    await dart.getByText(english ? "Not installed" : "未安装", { exact: true }).waitFor();
    assert.match(await dart.innerText(), /Google Dart SDK 3\.14\.3/);
    assert.equal(await dart.getByRole("button").count(), 2);
    assert.equal(await dartSwitch.isChecked(), true);
    await dartSwitch.click();
    assert.equal(await dartSwitch.isChecked(), false);
    await dartSwitch.click();
    assert.equal(await dartSwitch.isChecked(), true);
    const install = english ? "Install package" : "一键安装";
    const dependency = english ? "Install dependency" : "安装依赖";
    const uninstall = english ? "Uninstall" : "卸载";
    assert.match(await java.innerText(), /JDT LS 1\.58\.0/);
    assert.match(await csharp.innerText(), /csharp-ls 0\.28\.0/);
    assert.match(await csharp.innerText(), /10\.0\.405/);
    assert.doesNotMatch(await csharp.innerText(), /Missing dependency|缺少依赖/);
    await csharp.getByText(english ? "Not installed" : "未安装", { exact: true }).waitFor();
    assert.doesNotMatch(await csharp.innerText(), /\.nupkg/);
    assert.equal(await button(csharp, dependency).count(), 0);
    await button(java, dependency).waitFor();
    await checkWidth(panel);
    await button(java, install).click();
    await java.getByRole("status").waitFor();
    assert.equal(await refresh.isDisabled(), true);
    assert.equal(await dartSwitch.isDisabled(), true);
    assert.equal(await button(java, dependency).isDisabled(), true);
    await panel.page().evaluate(() => window.dispatchEvent(new Event("release-install")));
    await java.getByRole("alert").waitFor();
    assert.match(await java.innerText(), english ? /network/i : /网络/);
    await button(java, english ? "Retry" : "重试").click();
    await button(java, uninstall).waitFor();
    assert.equal(await button(java, install).count(), 0);
    await java.getByText(english ? "Missing dependency" : "缺少依赖", { exact: true }).waitFor();
    await button(java, dependency).click();
    await java.getByText(/21\.0\.13/).waitFor();
    assert.equal(await button(java, dependency).count(), 0);
    await button(java, english ? "Update" : "更新").click();
    assert.equal(await lastPackage(panel), "jdtls:update");
    await button(java, uninstall).click();
    await confirm(panel, english ? "Cancel" : "取消");
    assert.equal(await lastPackage(panel), "jdtls:update");
    await button(java, uninstall).click();
    await confirm(panel, uninstall);
    await button(java, install).waitFor();
    assert.match(await java.innerText(), /21\.0\.13/);
    await button(csharp, english ? "Offline import" : "离线导入").click();
    await button(csharp, uninstall).waitFor();
    assert.equal(await lastPackage(panel), "csharp-ls:import");
    assert.equal(await button(dart, dependency).count(), 0);
    await button(dart, install).click();
    await dart.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await dart.getByText(/3\.14\.3/).waitFor();
    assert.equal(await lastPackage(panel), "dart:install");
    await button(dart, uninstall).click();
    await confirm(panel, uninstall);
    await dart.getByText(english ? "Not installed" : "未安装", { exact: true }).waitFor();
    assert.equal(await lastPackage(panel), "dart:uninstall");
    await tab(panel, "projects").click();
    await button(panel, english ? "Revoke" : "撤销授权").click();
    await grant.waitFor();
    assert.equal(await toggle.isChecked(), true);
    await checkWidth(panel);
  }
  for (const english of [false, true]) {
    const legacy = await open(english ? "explicit&emptyList" : "explicit&conflict", english);
    const restore = english ? "Restore automatic discovery" : "恢复自动发现";
    await button(legacy, restore).waitFor();
    assert.doesNotMatch(await legacy.innerText(), /legacy-private|配置服务器|Configure servers/);
    assert.equal(await legacy.getByRole("listitem").count(), 0);
    await checkWidth(legacy);
    await button(legacy, restore).click();
    await confirm(legacy, english ? "Cancel" : "取消");
    assert.equal(await updates(legacy), 0);
    await button(legacy, restore).click();
    await confirm(legacy, restore);
    if (!english) {
      await legacy.getByText(/配置已在其他位置更改/).waitFor();
      assert.equal(await updates(legacy), 1);
      await button(legacy, restore).click();
      await confirm(legacy, restore);
    }
    await row(legacy, "typescript").waitFor();
    assert.equal(await button(legacy, restore).count(), 0);
  }
  const switched = await open("ready");
  await tab(switched, "runtime").click();
  await autoFetch(switched).click();
  await switched.page().getByRole("dialog").waitFor();
  await switched.page().evaluate(() => window.dispatchEvent(new Event("switch-lsp-target")));
  await autoFetch(switched).waitFor({ state: "detached" });
  await confirm(switched, "开启");
  await switched.getByText(/Host/).waitFor();
  assert.equal(await updates(switched), 0);
  const recheck = await open("ready&missingRust&failRecheck&unmanaged");
  await row(recheck, "rust-analyzer").waitFor();
  await tab(recheck, "optional").click();
  await button(row(recheck, "csharp-ls"), "一键安装").click();
  await recheck.getByRole("alert").waitFor();
  await button(recheck, "刷新").click();
  await tab(recheck, "optional").click();
  await row(recheck, "csharp-ls").waitFor();
  assert.equal(await updates(recheck), 1);
  assert.equal(await row(recheck, "csharp-ls").getByRole("button").count(), 0);
  const oldProbe = await open("ready&legacyProbe");
  await tab(oldProbe, "optional").click();
  await row(oldProbe, "jdtls").waitFor();
  assert.equal(await row(oldProbe, "jdtls").getByRole("button").count(), 0);
  await tab(oldProbe, "runtime").click();
  await checkNoManifest(oldProbe);
  assert.equal(await autoFetch(oldProbe).isChecked(), false);
  assert.equal(await autoFetch(oldProbe).isDisabled(), true);
  assert.equal(await updates(oldProbe), 0);
  for (const flag of ["remote", "samePath", "web", "empty"]) {
    const panel = await open(flag);
    await panel.getByText(flag === "empty" ? /选择.*本地工作区/ : /Host/).waitFor();
    assert.equal(await panel.getByRole("switch").count(), 0);
    assert.equal(await panel.getByRole("button").count(), 0);
    assert.equal(await updates(panel), 0);
  }
  assert.deepEqual(errors, [], diagnostics());
}
