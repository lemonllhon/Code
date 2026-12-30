import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const ui = resolve(desktopRoot, "../ui");

test("本地输入框可打开设置并显式读取窗口，Web/远端隐藏入口，旧检测结果隔离", async (t) => {
  const ports = {
    "@/shared/hooks/usePlatform.js":
      "export const usePlatform=()=>window.platform, useOptionalPlatform=usePlatform;",
    "@/shared/hooks/useServices.js":
      "export const useServices=()=>window.services, useOptionalServices=useServices;",
    "@/shared/hooks/useSettingService.js": "export const useSettings=()=>({settings:{}});",
    "@/features/cua-permission/hooks/useCuaPermissionStatus.js":
      "export const useCuaPermissionStatus=()=>({status:null});",
    "@/features/conversation/store/lcodeSessionStore.js":
      "export const useLCodeSessionStore=()=>false;",
    "@/features/conversation/store/lcodeSessionStoreSelectors.js":
      "export const getWorkspaceState=()=>null, hasRunningWorkspaceTask=()=>false;",
    "@/features/app-shell/store/TabStoreProvider.js":
      "export const useOptionalTabStore=()=>window.openSettings;",
    "@/features/settings/plugins-mcp/store/pluginManagementStore.js": `import {LCODE_CUA_OFFICIAL_PLUGIN_ID} from "@lcode/shared";
      const state={plugins:[{id:LCODE_CUA_OFFICIAL_PLUGIN_ID,enabled:true}],initialize:async()=>{}};
      export const usePluginManagementStore=select=>select(state);`,
    "@/shared/i18n/IntlProvider.js": `import messages from "@/shared/i18n/locales/zh-CN.ts";
      export const useLCodeIntl=()=>({intl:{formatMessage:({id})=>messages[id]??id}});`,
    "@/features/conversation/markdown-elements/code-block.js": "export const CodeBlock=()=>null;",
  };
  const bundle = await build({
    stdin: {
      resolveDir: ui,
      loader: "jsx",
      contents: `
      import {createRoot} from "react-dom/client";
      import {TooltipProvider} from "@/components/ui/tooltip.js";
      import {V4ComposerCuaEntry} from "@/features/composer/core/V4ComposerCuaEntry.js";
      import {ComputerUseSection} from "@/features/settings/general/ComputerUseSection.js";
      import {consumeInitialSettingsSection} from "@/features/settings/shell/model/settingsNavigation.js";
      const root=createRoot(document.getElementById("root"));
      window.calls=[];
      window.platform={executeDesktopCommand:async()=>{}};
      window.services={cuaPermissionService:{
        testInput:(path,identity,runId)=>{window.run=[path,identity,runId];return new Promise(done=>window.inputDone=done)},
        cancelInputTest:async(path,identity,runId)=>{window.cancelled=[path,identity,runId]},
        testWindowRead:(path,identity,options)=>{
        window.calls.push([path,identity]); window.lastOptions=options;
        return new Promise(done=>window.finish=done);
      }}};
      window.render=(screen,args)=>{
        window.openSettings=()=>window.render(consumeInitialSettingsSection(),args);
        root.render(<TooltipProvider>{screen==="computerUse"
          ? <ComputerUseSection {...args}/> : <V4ComposerCuaEntry {...args}/>}</TooltipProvider>);
      };
    `,
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    tsconfig: resolve(ui, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{ "PROD": false }' },
    loader: { ".svg": "dataurl", ".png": "dataurl" },
    plugins: [
      {
        name: "test-ports",
        setup(builder) {
          builder.onResolve({ filter: /^@\// }, ({ path }) =>
            Object.hasOwn(ports, path) ? { path, namespace: "ports" } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: "ports" }, ({ path }) => ({
            contents: ports[path],
            resolveDir: ui,
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({ executablePath: process.env.LCODE_TEST_BROWSER_PATH });
  t.after(() => browser.close());
  for (const userAgent of [
    "X11; Linux x86_64",
    "Windows NT 10.0",
    "Macintosh; Intel Mac OS X 14_0",
  ]) {
    const page = await browser.newPage({ userAgent });
    await page.route("http://cua.test/", (route) =>
      route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }),
    );
    await page.goto("http://cua.test/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const local = {
      isDesktop: true,
      isMacDesktop: userAgent.startsWith("Macintosh"),
      isWindowsDesktop: userAgent.startsWith("Windows"),
      workspacePath: "/a",
      workspaceIdentity: "one",
    };
    const render = async (screen, args) => {
      await page.evaluate(([screen, args]) => window.render(screen, args), [screen, args]);
      await page.evaluate(() => new Promise(requestAnimationFrame));
    };
    const entry = page.locator("button[data-cua-state]");
    await render("composer", { ...local, isDesktop: false });
    assert.equal(await entry.count(), 0);
    await render("composer", { ...local, remoteSessionId: "remote" });
    assert.equal(await entry.count(), 0);
    if (local.isMacDesktop) await render("computerUse", local);
    else {
      await render("composer", local);
      await entry.waitFor();
      assert.equal(await entry.getAttribute("data-cua-state"), "enabled");
      await entry.click();
    }
    const check = page.getByRole("button", { name: "测试窗口读取" });
    await check.waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    await check.evaluate((button) => {
      button.click();
      button.click();
    });
    assert.deepEqual(await page.evaluate(() => window.calls), [["/a", "one"]]);
    assert.notEqual(await page.evaluate(() => window.lastOptions?.probeWindowCapture), true);
    await page.evaluate(() => window.finish({ ok: false, reason: "window-not-found" }));
    await page.getByRole("status").filter({ hasText: "没有找到 LCode 窗口" }).waitFor();
    await check.click();
    await render("computerUse", { ...local, workspaceIdentity: "two" });
    await page.evaluate(() => window.finish({ ok: true }));
    assert.equal(await page.getByText("已验证可以读取 LCode 窗口").count(), 0);
    await check.click();
    await page.evaluate(() => window.finish({ ok: true }));
    await page.getByRole("status").filter({ hasText: "已验证可以读取 LCode 窗口" }).waitFor();
    await page.setViewportSize({ width: 375, height: 812 });
    const capture = page.getByRole("button", { name: "检测窗口截图" });
    await capture.press("Enter", { timeout: 2500 });
    await page.waitForFunction(() => window.lastOptions?.probeWindowCapture === true);
    await page.evaluate(() =>
      window.finish({
        ok: true,
        capture: "failed",
        diagnostics: {
          helperVersion: "1.0.8",
          features: ["interrupt", "inputProbe"],
          keyboard: true,
          pointer: true,
          text: false,
        },
      }),
    );
    const result = page.getByRole("status").filter({ hasText: "1.0.8" });
    await result.waitFor({ timeout: 2500 });
    assert.match(await result.innerText(), /窗口截图\s*检测失败/u);
    assert.match(await result.innerText(), /键盘\s*接口就绪/u);
    assert.match(await result.innerText(), /文字输入\s*接口不可用/u);
    await check.click();
    await page.evaluate(() => window.finish({ ok: true, diagnostics: {} }));
    await page.getByRole("status").filter({ hasText: "未声明版本" }).waitFor({ timeout: 2500 });
    assert.equal(await result.count(), 0);
    await check.click();
    await page.evaluate(() =>
      window.finish({ ok: false, reason: "helper-start-failed", reasonCode: "UINPUT_DENIED" }),
    );
    await page.getByRole("status").filter({ hasText: "/dev/uinput" }).waitFor({ timeout: 2500 });
    const input = page.getByRole("button", { name: "在测试窗口验证输入" });
    await input.press("Enter", { timeout: 2500 });
    await page.getByRole("button", { name: "停止自检" }).click({ timeout: 2500 });
    assert.deepEqual(
      await page.evaluate(() => window.run),
      await page.evaluate(() => window.cancelled),
    );
    await page.evaluate(() => window.inputDone({ ok: false, reason: "input-cancelled" }));
    await page.getByRole("status").filter({ hasText: "输入自检已取消" }).waitFor({ timeout: 2500 });
    await input.click();
    await page.evaluate(() =>
      window.inputDone({
        ok: true,
        input: { pointer: "passed", keyboard: "passed", interrupt: "passed", text: "passed" },
        diagnostics: { features: ["safeInput", "interrupt"] },
      }),
    );
    const verified = page.getByRole("status").filter({ hasText: "已验证测试窗口的真实输入" });
    await verified.waitFor({ timeout: 2500 });
    assert.match(await verified.innerText(), /键盘\s*实测通过/u);
    await input.click();
    await render("computerUse", { ...local, remoteSessionId: "remote" });
    await page.waitForFunction(() => window.cancelled[2] === window.run[2]);
    await page.evaluate(() => window.inputDone({ ok: true }));
    assert.equal(await input.count(), 0);
    assert.equal(await check.count(), 0);
    await page.close();
  }
});
