import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const uiRoot = resolve(desktopRoot, "../ui");
const source = (path) => JSON.stringify(join(uiRoot, "src", path).replaceAll("\\", "/"));

test(
  "商店与管理页隐藏内置卸载并可启停，pending 防重复且失败回滚",
  { timeout: 30000 },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "plugin-store-toggle-"));
    let browser, server;
    t.after(async () => {
      await browser?.close();
      await new Promise((done) => (server ? server.close(done) : done()));
      await cleanupFixtureDirectory(directory);
    });
    const ports = {
      "@/i18n/IntlProvider.js": `import messages from ${source("i18n/locales/zh-CN.ts")};export const useLCodeIntl=()=>({locale:'zh-CN',intl:{formatMessage:({id})=>messages[id]??id}});`,
      "@/hooks/useServices.js":
        "export const useServices=()=>({pluginManagementService:window.service,skillsService:{}});export const useOptionalServices=useServices;",
      "@/hooks/useLCodeSessionService.js": "export const useLCodeSessionService=()=>null;",
      "@/hooks/usePluginStoreOrder.js":
        "export const usePluginStoreOrder=()=>({order:null,refresh:async()=>{}});",
      "@/store/lcodeSessionStore.js": "export const useLCodeSessionStore=()=>false;",
      "@/store/TabStoreProvider.js":
        "const state={tabs:[{id:'fixture',kind:'workspace',label:'fixture',workspacePath:'/fixture',workspaceIdentity:'fixture-id',remoteSessionId:'fixture-session'}],activeWorkspacePath:'/fixture',activeWorkspaceIdentity:'fixture-id'};export const useTabStore=selector=>selector(state);",
      "@/hooks/useWorkspaceServices.js":
        "export const useBaseWorkspaceServices=()=>({});export const useWorkspaceServicesResolution=()=>({services:{pluginManagementService:window.service},rpcReady:true});",
      "@/settings/McpSettingsSection.js": "export const McpSettingsSection=()=>null;",
      "@/settings/SkillsSection.js": "export const SkillsSection=()=>null;",
      "@/settings/CommandsSection.js": "export const CommandsSection=()=>null;",
      "@/lib/lcodeDraftSkillInvalidation.js":
        "export const invalidateDeferredDraftSessionForSkillChange=async()=>{window.refreshed++};",
      "@/lib/skillStoreRefresh.js":
        "export const refreshSharedSkillStoreForWorkspace=async()=>{window.refreshed++};",
      "@/settings/SettingsHeaderBreadcrumb.js": "export const SettingsBreadcrumbReporter=()=>null;",
      "@/settings/PluginAddMenu.js": "export const PluginAddMenu=()=>null;",
      "@/settings/PluginStoreListView.js": `import React from 'react';import {PluginStoreItemMenu} from ${source("settings/PluginStoreCard.tsx")};export const PluginStoreListView=({items,actions})=>React.createElement('div',null,...items.map(item=>React.createElement(PluginStoreItemMenu,{key:item.id,item,actions})));`,
    };
    await build({
      stdin: {
        resolveDir: desktopRoot,
        contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import {PluginStorePage} from ${source("settings/PluginStorePage.tsx")};
      import {PluginsSection} from ${source("settings/PluginsSection.tsx")};
      import {TooltipProvider} from ${source("components/ui/tooltip.tsx")};
      import {usePluginManagementStore} from ${source("store/pluginManagementStore.ts")};
      window.calls=[];window.refreshed=0;
      const plugin={id:'plugin-creator@lcode-plugins-official',name:'plugin-creator',source:'official',enabled:true};
      window.service={listPlugins:async()=>({plugins:[{...plugin},...(window.includePersonal?[{...plugin,id:'personal@fixture',name:'personal',source:'marketplace'}]:[])],diagnostics:[]}),getPluginsOverview:async()=>({marketplaces:[],availablePlugins:[],installedPlugins:[],restorableBuiltins:[],diagnostics:[]}),
        setPluginEnabled:async params=>{window.calls.push(params);await new Promise(resolve=>window.finishToggle=resolve);if(window.failNext){window.failNext=false;throw Error('fixture write failed')}plugin.enabled=params.enabled;return {plugin:{...plugin},enabled:plugin.enabled};}};
      window.store=usePluginManagementStore;
      const root=createRoot(document.getElementById('root'));
      window.renderManager=()=>{window.includePersonal=true;root.render(React.createElement(TooltipProvider,null,React.createElement(PluginsSection,{workspacePath:'/fixture',workspaceIdentity:'fixture-id',isDesktop:true,isWindowsDesktop:true,onOpenPluginStore:()=>{}})))};
      root.render(React.createElement(TooltipProvider,null,React.createElement(PluginStorePage,{workspacePath:'/fixture',workspaceIdentity:'fixture-id',onManageInstalled:()=>{}})));
    `,
      },
      outfile: join(directory, "fixture.js"),
      bundle: true,
      platform: "browser",
      format: "esm",
      jsx: "automatic",
      tsconfig: join(uiRoot, "tsconfig.json"),
      define: { "process.env.NODE_ENV": '"test"', "import.meta.env.PROD": "false" },
      loader: { ".png": "dataurl", ".svg": "dataurl" },
      plugins: [
        {
          name: "fixture-ports",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              if (Object.hasOwn(ports, args.path)) return { path: args.path, namespace: "fixture" };
              if (args.path.endsWith("openWorkspacePageThemeHero.js"))
                return { path: "hero", namespace: "fixture" };
            });
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
              contents: ports[args.path] ?? "export const ThemeHeroVisual=()=>null;",
              loader: "js",
              resolveDir: desktopRoot,
            }));
          },
        },
      ],
    });
    const bundle = await readFile(join(directory, "fixture.js"));
    server = createServer((req, res) => {
      res.setHeader("content-type", req.url === "/fixture.js" ? "text/javascript" : "text/html");
      res.end(
        req.url === "/fixture.js"
          ? bundle
          : '<div id="root"></div><script type="module" src="/fixture.js"></script>',
      );
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    browser = await chromium.launch({ headless: true });
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(3000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto("http://127.0.0.1:" + server.address().port);
      const menu = page.getByTestId("plugin-store-item-menu");
      const toggle = page.getByTestId("plugin-store-menu-enabled");
      await menu.click().catch((error) => {
        throw new Error(JSON.stringify(errors), { cause: error });
      });
      assert.equal(await page.getByTestId("plugin-store-menu-uninstall").count(), 0);
      await toggle.waitFor({ timeout: 3000 });
      assert.match(await toggle.textContent(), /停用/);
      await toggle.click();
      await page.waitForFunction(() => window.calls.length === 1);
      await menu.click();
      assert.equal(await toggle.getAttribute("aria-disabled"), "true");
      assert.match(await toggle.textContent(), /启用/);
      await page.evaluate(() => window.finishToggle());
      await page.waitForFunction(
        () => window.store.getState().togglingPluginId === null && window.refreshed === 2,
      );
      assert.equal(await page.evaluate(() => window.calls[0].scope), "user");
      assert.equal(await page.evaluate(() => window.calls[0].workspaceIdentity), "fixture-id");
      await toggle.click();
      await page.waitForFunction(() => window.calls.length === 2);
      await page.evaluate(() => window.finishToggle());
      await page.waitForFunction(() => window.refreshed === 4);
      await page.evaluate(() => (window.failNext = true));
      await menu.click();
      await toggle.click();
      await page.waitForFunction(() => window.calls.length === 3);
      await page.evaluate(() => window.finishToggle());
      await page.waitForFunction(
        () => window.store.getState().togglingPluginId === null && window.store.getState().error,
      );
      assert.equal(await page.evaluate(() => window.store.getState().plugins[0].enabled), true);
      assert.equal(await page.evaluate(() => window.refreshed), 4);
      await page.evaluate(() => window.renderManager());
      const builtinRow = page.locator(
        '[data-testid="plugin-settings-plugin-row"][data-plugin-id="plugin-creator@lcode-plugins-official"]',
      );
      await builtinRow.getByRole("button", { name: "更多", exact: true }).click();
      assert.equal(await page.getByRole("menuitem", { name: "卸载", exact: true }).count(), 0);
      const managerToggle = page.getByTestId("plugin-settings-menu-enabled");
      assert.match(await managerToggle.textContent(), /停用/);
      await managerToggle.click();
      await page.waitForFunction(() => window.calls.length === 4);
      await page.evaluate(() => window.finishToggle());
      await page.waitForFunction(() => window.store.getState().togglingPluginId === null);
      assert.equal(await builtinRow.getByRole("switch").getAttribute("aria-checked"), "false");
      await builtinRow.getByRole("button", { name: "更多", exact: true }).click();
      assert.match(await managerToggle.textContent(), /启用/);
      await page.keyboard.press("Escape");
      const personalRow = page.locator(
        '[data-testid="plugin-settings-plugin-row"][data-plugin-id="personal@fixture"]',
      );
      await personalRow.getByRole("button", { name: "更多", exact: true }).click();
      assert.equal(await page.getByRole("menuitem", { name: "卸载", exact: true }).count(), 1);
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
