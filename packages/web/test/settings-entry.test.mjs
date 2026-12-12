import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

// Vite 热更新会为同一模块附加版本参数，闸门仍须覆盖动态加载请求。
const settingsModuleRequest = /\/SettingsPage\.tsx(?:\?.*)?$/;

test(
  "语言服务器设置：固定服务、可选包、旧列表恢复及本地授权边界",
  { timeout: 180_000 },
  async (t) => {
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
      const panel = await open(english ? "fail&holdInstall" : "combination&holdInstall", english);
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
      await go.getByText(english ? /Missing dependency/ : /缺少依赖/).waitFor();
      assert.equal(await panel.getByRole("listitem").count(), 9);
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
      const grant = button(panel, english ? "Authorize" : "授权");
      await grant.click();
      await ts.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
      await refresh.click();
      await go.getByText(english ? /Missing dependency/ : /缺少依赖/).waitFor();
      await button(panel, english ? "Reload servers" : "热更新").click();
      await panel.getByText(english ? /Reload requested/ : /已请求热更新/).waitFor();
      assert.equal(await goToggle.isChecked(), false);
      await goToggle.click();
      await go.getByText(english ? "Available" : "可用", { exact: true }).waitFor();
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
    const recheck = await open("failRecheck&unmanaged");
    await button(row(recheck, "csharp-ls"), "一键安装").click();
    await recheck.getByRole("alert").waitFor();
    await button(recheck, "刷新").click();
    await row(recheck, "csharp-ls").waitFor();
    assert.equal(await updates(recheck), 1);
    assert.equal(await row(recheck, "csharp-ls").getByRole("button").count(), 0);
    const oldProbe = await open("legacyProbe");
    await row(oldProbe, "jdtls").waitFor();
    assert.equal(await row(oldProbe, "jdtls").getByRole("button").count(), 0);
    for (const flag of ["remote", "samePath", "web", "empty"]) {
      const panel = await open(flag);
      await panel.getByText(flag === "empty" ? /选择.*本地工作区/ : /Host/).waitFor();
      assert.equal(await panel.getByRole("switch").count(), 0);
      assert.equal(await panel.getByRole("button").count(), 0);
      assert.equal(await updates(panel), 0);
    }
    assert.deepEqual(errors, [], diagnostics());
  },
);

test(
  "settings entry keeps lazy loading opaque and preloads only on settings intent",
  { timeout: 240_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);

    async function pageFor(
      t,
      { width = 1280, language = "zh", theme = "zai-dark", ...flags } = {},
    ) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(10_000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      let release;
      let requests = 0;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      await page.route(settingsModuleRequest, async (route) => {
        requests++;
        await held;
        await route.continue();
      });
      t.after(async () => {
        release();
        await page.close();
        assert.deepEqual(errors, [], diagnostics());
      });
      const query = new URLSearchParams({ lang: language, theme, ...flags });
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/settings-entry.html?${query}`);
      await page.getByTestId("task-settings-button").waitFor();
      assert.equal(requests, 0, "the fresh workspace must not import SettingsPage eagerly");
      assert.equal(await page.getByTestId("settings-page").count(), 0);
      return { page, release, requestCount: () => requests };
    }

    async function readFallback(page) {
      const status = page.getByRole("status");
      await status.waitFor();
      assert.equal(await status.getAttribute("aria-busy"), "true");
      assert.equal(await page.getByTestId("settings-page").count(), 0);
      assert.equal(
        await page.locator("main[data-active-nav]").getAttribute("data-active-nav"),
        "settings",
      );
      return status.evaluate((element) => {
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        const context = document.createElement("canvas").getContext("2d");
        const rgba = (color) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data];
        };
        const ancestors = [];
        for (let node = element; node; node = node.parentElement) {
          const current = getComputedStyle(node);
          ancestors.push({
            opacity: current.opacity,
            filter: current.filter,
            backdropFilter: current.backdropFilter,
            animation: current.animationName,
            transition: current.transitionDuration,
          });
        }
        return {
          background: rgba(style.backgroundColor),
          themeBackground: rgba(style.getPropertyValue("--color-background")),
          bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
          viewport: { width: innerWidth, height: innerHeight },
          ancestors,
        };
      });
    }

    function assertOpaqueFallback(appearance) {
      assert.equal(
        appearance.background[3],
        255,
        "pending settings must paint an opaque background (alpha 1)",
      );
      assert.deepEqual(
        appearance.background,
        appearance.themeBackground,
        "loading must use the current theme background",
      );
      assert.deepEqual(
        appearance.bounds,
        { x: 0, y: 0, ...appearance.viewport },
        "loading must cover the full viewport",
      );
      for (const style of appearance.ancestors) {
        assert.equal(style.opacity, "1");
        assert.equal(style.filter, "none");
        assert.equal(style.backdropFilter, "none");
        assert.equal(style.animation, "none");
        assert.ok(
          style.transition.split(",").every((duration) => Number.parseFloat(duration) === 0),
        );
      }
    }

    for (const width of [1280, 390]) {
      for (const language of ["zh", "en"]) {
        for (const theme of ["zai-dark", "zai-light"]) {
          await t.test(
            `first click ${width}px ${language} ${theme} preserves draft and module cache`,
            async (t) => {
              const { page, release, requestCount } = await pageFor(t, { width, language, theme });
              const draft = page.getByTestId("workspace-draft");
              await draft.fill("Draft survives settings navigation");
              await page.getByTestId("workspace-mounts").filter({ hasText: "1" }).waitFor();
              const requested = page.waitForRequest(settingsModuleRequest);
              // click 自身会移入并聚焦；模块闸门保证提前加载也不能抢走真实 pending 场景。
              await page.getByTestId("task-settings-button").click();
              await requested;
              assert.equal(requestCount(), 1);
              const appearance = await readFallback(page);
              assert.match(
                await page.getByRole("status").innerText(),
                language === "zh" ? /加载/ : /Loading/,
              );
              release();
              await page.getByTestId("settings-page").waitFor();
              await page.getByTestId("settings-back-button").click();
              await draft.waitFor();
              assert.equal(await draft.inputValue(), "Draft survives settings navigation");
              assert.equal(await page.getByTestId("workspace-mounts").innerText(), "1");
              assert.equal(
                await page.locator("main[data-active-nav]").getAttribute("data-active-nav"),
                "workspace",
              );
              await page.getByTestId("task-settings-button").click();
              await page.getByTestId("settings-page").waitFor();
              assert.equal(requestCount(), 1, "reopening must reuse the loaded browser module");
              assertOpaqueFallback(appearance);
            },
          );
        }
      }
    }

    for (const intent of ["hover", "focus"]) {
      await t.test(`${intent} preloads before navigation without mounting settings`, async (t) => {
        const { page, release, requestCount } = await pageFor(t);
        const settings = page.getByTestId("task-settings-button");
        const requested = page.waitForRequest(settingsModuleRequest, { timeout: 5_000 });
        // 先注册失败处理，旧实现不预加载时明确失败，避免测试自身制造未处理拒绝。
        const observed = requested.then(
          (request) => request,
          () => null,
        );
        await settings[intent]();
        const request = await observed;
        assert.ok(request, `${intent} must request SettingsPage before click`);
        assert.equal(requestCount(), 1);
        assert.equal(
          await page.locator("main[data-active-nav]").getAttribute("data-active-nav"),
          "workspace",
        );
        assert.equal(await page.getByTestId("settings-page").count(), 0);
        assert.equal(await page.locator('[role="status"][aria-busy="true"]').count(), 0);
        assert.equal(await page.getByTestId("workspace-draft").isVisible(), true);
        release();
        // 等同一 URL 的模块求值完成；依赖也已就绪，仍不挂载设置页或改变导航。
        await page.evaluate((url) => import(url).then(() => {}), request.url());
        assert.equal(await page.getByTestId("settings-page").count(), 0);
        assert.equal(
          await page.locator("main[data-active-nav]").getAttribute("data-active-nav"),
          "workspace",
        );
        await page.getByTestId("workspace-draft").focus();
        await page.mouse.move(0, 0);
        await settings.hover();
        await settings.focus();
        await settings.click();
        await page.getByTestId("settings-page").waitFor();
        assert.equal(
          requestCount(),
          1,
          "repeated hover/focus and open must share the browser module cache",
        );
      });
    }

    for (const theme of ["zai-dark", "zai-light"]) {
      await t.test(`entry without workspace has an opaque ${theme} fallback`, async (t) => {
        const { page, release, requestCount } = await pageFor(t, {
          width: 390,
          theme,
          empty: "1",
        });
        await page.getByTestId("task-settings-button").click();
        const appearance = await readFallback(page);
        assert.equal(requestCount(), 1);
        assert.equal(await page.getByTestId("workspace-draft").count(), 0);
        release();
        await page.getByTestId("settings-page").waitFor();
        assertOpaqueFallback(appearance);
      });
    }

    await t.test("back-mode footer hover and focus never import settings", async (t) => {
      const { page, requestCount } = await pageFor(t, { back: "1" });
      const back = page.getByTestId("task-settings-button");
      assert.equal(await back.getAttribute("aria-label"), "返回工作区");
      await back.hover();
      await back.focus();
      assert.equal(await page.getByTestId("workspace-draft").isVisible(), true);
      assert.equal(requestCount(), 0);
      assert.equal(await page.getByTestId("settings-page").count(), 0);
      assert.equal(
        await page.locator("main[data-active-nav]").getAttribute("data-active-nav"),
        "workspace",
      );
    });
  },
);
