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
  const updates = (panel) =>
    panel.page().evaluate(() => Number(document.body.dataset.lspUpdates ?? 0));
  const lastPackage = (panel) => panel.page().evaluate(() => document.body.dataset.lspPackage);
  const lastCargo = (panel) =>
    panel.page().evaluate(() => JSON.parse(document.body.dataset.lspCargo ?? "null"));
  const childManifest = "rust $& project with spaces/Cargo.toml";
  async function chooseCargo(panel, manifest) {
    const combo = row(panel, "rust-analyzer").getByRole("combobox");
    await combo.click();
    await panel.page().getByRole("option", { name: manifest, exact: true }).click();
    assert.equal(await combo.innerText(), manifest);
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
  for (const english of [false, true]) {
    const panel = await open(
      english
        ? "fail&holdInstall&cargoFailure=reload"
        : "combination&holdInstall&cargoFailure=conflict",
      english,
    );
    const refresh = button(panel, english ? "Refresh" : "刷新");
    if (english) {
      await panel.getByRole("alert").waitFor();
      await refresh.click();
    }
    await panel.getByText("/fixture/canonical-workspace").waitFor();
    const ts = row(panel, "typescript");
    const go = row(panel, "gopls");
    const java = row(panel, "jdtls");
    const csharp = row(panel, "csharp-ls");
    const rust = row(panel, "rust-analyzer");
    const dart = row(panel, "dart");
    const dartSwitch = dart.getByRole("switch", { name: "Dart / Flutter" });
    const fetchLabel = english ? "Fetch dependencies" : "获取项目依赖";
    const fetch = button(rust, fetchLabel);
    const manifests = rust.getByRole("combobox");
    await go.getByText(english ? /Missing dependency/ : /缺少依赖/).waitFor();
    assert.equal(await panel.getByRole("listitem").count(), 10);
    assert.equal(await fetch.count(), 0);
    assert.equal(await manifests.count(), 0);
    assert.match(
      await dart.innerText(),
      english ? /No Dart SDK.*Flutter SDK/ : /未检测到 Dart SDK.*Flutter SDK/,
    );
    assert.equal(await dart.getByRole("button").count(), 0);
    assert.equal(await dartSwitch.isChecked(), true);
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
    assert.equal(await fetch.count(), 0);
    const grant = button(panel, english ? "Authorize" : "授权");
    await grant.click();
    await ts.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await manifests.waitFor();
    await rust.getByRole("switch").click();
    await manifests.waitFor({ state: "detached" });
    assert.equal(await fetch.count(), 0);
    await rust.getByRole("switch").click();
    await manifests.waitFor();
    await toggle.click();
    await manifests.waitFor({ state: "detached" });
    await toggle.click();
    await manifests.waitFor();
    await refresh.click();
    await go.getByText(english ? /Missing dependency/ : /缺少依赖/).waitFor();
    await button(panel, english ? "Reload servers" : "热更新").click();
    await panel.getByText(english ? /Reload requested/ : /已请求热更新/).waitFor();
    assert.equal(await goToggle.isChecked(), false);
    await goToggle.click();
    await go.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await dart.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
    await dartSwitch.click();
    await dart.getByText(english ? "Disabled" : "已关闭", { exact: true }).waitFor();
    assert.equal(await dartSwitch.isChecked(), false);
    assert.equal(await dart.getByRole("button").count(), 0);
    const beforeFetch = await updates(panel);
    assert.equal(await fetch.isDisabled(), true);
    await chooseCargo(panel, childManifest);
    await checkWidth(panel);
    await fetch.click();
    const dialog = panel.page().getByRole("dialog");
    const warning = await dialog.innerText();
    assert.ok(warning.includes("/fixture/canonical-workspace"));
    assert.ok(warning.includes(childManifest));
    assert.match(
      warning,
      english ? /Cargo configuration.*network.*cache/ : /Cargo 配置.*联网.*缓存/,
    );
    assert.match(warning, english ? /valid Cargo\.lock/ : /有效的 Cargo\.lock/);
    await checkWidth(dialog);
    assert.equal(await updates(panel), beforeFetch);
    await confirm(panel, english ? "Cancel" : "取消");
    assert.equal(await updates(panel), beforeFetch);
    await fetch.click();
    await confirm(panel, fetchLabel);
    await panel
      .getByRole("alert")
      .filter({ hasText: english ? /reload request/ : /配置已在其他位置更改/ })
      .waitFor();
    assert.deepEqual(await lastCargo(panel), {
      kind: "fetchCargo",
      workspacePath: "/fixture/file-project",
      root: "/fixture/canonical-workspace",
      manifest: childManifest,
      confirmed: true,
    });
    assert.equal(await updates(panel), beforeFetch + 1);
    assert.equal(await fetch.isDisabled(), true);
    await chooseCargo(panel, "Cargo.toml");
    await fetch.click();
    assert.ok(!(await dialog.innerText()).includes(childManifest));
    await confirm(panel, fetchLabel);
    await panel.getByText(english ? /Dependencies fetched/ : /已获取项目依赖/).waitFor();
    assert.equal((await lastCargo(panel)).manifest, "Cargo.toml");
    assert.equal(await updates(panel), beforeFetch + 2);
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
    if (!english) {
      await panel.page().setViewportSize({ width: 390, height: 980 });
      await checkWidth(panel);
    }
    await button(java, install).click();
    await java.getByRole("status").waitFor();
    assert.equal(await refresh.isDisabled(), true);
    assert.equal(await goToggle.isDisabled(), true);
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
    await button(panel, english ? "Revoke" : "撤销授权").click();
    await grant.waitFor();
    assert.equal(await fetch.count(), 0);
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
  const cargo = await open("ready&holdCargo");
  const rust = row(cargo, "rust-analyzer");
  const fetch = button(rust, "获取项目依赖");
  await chooseCargo(cargo, childManifest);
  await fetch.click();
  await confirm(cargo, "获取项目依赖");
  await rust.getByRole("status").waitFor();
  assert.equal(await fetch.isDisabled(), true);
  assert.equal(await rust.getByRole("combobox").isDisabled(), true);
  assert.equal(await button(cargo, "热更新").isDisabled(), true);
  assert.equal(await button(cargo, "刷新").isDisabled(), true);
  assert.equal(await updates(cargo), 1);
  await cargo.page().evaluate(() => window.dispatchEvent(new Event("release-cargo")));
  await cargo
    .getByRole("alert")
    .filter({ hasText: /获取项目依赖失败/ })
    .waitFor();
  await button(cargo, "刷新").click();
  await cargo.getByRole("alert").waitFor({ state: "detached" });
  assert.equal(await updates(cargo), 1);
  await chooseCargo(cargo, "Cargo.toml");
  await fetch.click();
  await cargo.page().getByRole("dialog").waitFor();
  await cargo.page().evaluate(() => window.dispatchEvent(new Event("switch-lsp-target")));
  await rust.waitFor({ state: "detached" });
  await confirm(cargo, "获取项目依赖");
  await cargo.getByText(/Host/).waitFor();
  assert.equal(await updates(cargo), 1);
  const recheck = await open("ready&missingRust&failRecheck&unmanaged");
  await row(recheck, "rust-analyzer").waitFor();
  assert.equal(await button(recheck, "获取项目依赖").count(), 0);
  await button(row(recheck, "csharp-ls"), "一键安装").click();
  await recheck.getByRole("alert").waitFor();
  await button(recheck, "刷新").click();
  await row(recheck, "csharp-ls").waitFor();
  assert.equal(await updates(recheck), 1);
  assert.equal(await row(recheck, "csharp-ls").getByRole("button").count(), 0);
  const oldProbe = await open("ready&noCargo&legacyProbe");
  await row(oldProbe, "jdtls").waitFor();
  assert.equal(await button(oldProbe, "获取项目依赖").count(), 0);
  assert.equal(await row(oldProbe, "jdtls").getByRole("button").count(), 0);
  for (const flag of ["remote", "samePath", "web", "empty"]) {
    const panel = await open(flag);
    await panel.getByText(flag === "empty" ? /选择.*本地工作区/ : /Host/).waitFor();
    assert.equal(await panel.getByRole("switch").count(), 0);
    assert.equal(await panel.getByRole("button").count(), 0);
    assert.equal(await updates(panel), 0);
  }
  assert.deepEqual(errors, [], diagnostics());
}
