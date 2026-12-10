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
  "个人市场可删除并重新添加已卸载插件，内置插件可启停且隐藏卸载",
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
      "@/shared/i18n/IntlProvider.js": `import messages from ${source("shared/i18n/locales/zh-CN.ts")};export const useLCodeIntl=()=>({locale:'zh-CN',intl:{formatMessage:({id},values)=>String(messages[id]??id).replace(/\\{(\\w+)\\}/g,(match,key)=>values?.[key]??match)}});`,
      "@/shared/hooks/useServices.js":
        "export const useServices=()=>({pluginManagementService:window.service,skillsService:{}});export const useOptionalServices=useServices;",
      "@/shared/hooks/useLCodeSessionService.js": "export const useLCodeSessionService=()=>null;",
      "@/features/settings/plugins-mcp/hooks/usePluginStoreOrder.js":
        "export const usePluginStoreOrder=()=>({order:null,refresh:async()=>{}});",
      "@/features/conversation/store/lcodeSessionStore.js":
        "export const useLCodeSessionStore=()=>false;",
      "@/features/app-shell/store/TabStoreProvider.js":
        "const state={tabs:[{id:'fixture',kind:'workspace',label:'fixture',workspacePath:'/fixture',workspaceIdentity:'fixture-id',remoteSessionId:'fixture-session'}],activeWorkspacePath:'/fixture',activeWorkspaceIdentity:'fixture-id'};export const useTabStore=selector=>selector(state);",
      "@/shared/hooks/useWorkspaceServices.js":
        "export const useBaseWorkspaceServices=()=>({});export const useWorkspaceServicesResolution=()=>({services:{pluginManagementService:window.service},rpcReady:true});",
      "@/features/settings/plugins-mcp/McpSettingsSection.js":
        "export const McpSettingsSection=()=>null;",
      "@/features/settings/plugins-mcp/SkillsSection.js": "export const SkillsSection=()=>null;",
      "@/features/settings/plugins-mcp/CommandsSection.js":
        "export const CommandsSection=()=>null;",
      "@/features/settings/plugins-mcp/model/lcodeDraftSkillInvalidation.js":
        "export const invalidateDeferredDraftSessionForSkillChange=async()=>{window.refreshed++};",
      "@/features/settings/plugins-mcp/model/skillStoreRefresh.js":
        "export const refreshSharedSkillStoreForWorkspace=async()=>{window.refreshed++};",
      "@/features/settings/shell/SettingsHeaderBreadcrumb.js":
        "export const SettingsBreadcrumbReporter=()=>null;",
      "@/features/settings/plugins-mcp/hooks/usePluginCreator.js":
        "export const usePluginCreator=()=>({available:false,busy:false,create:async()=>{}});",
      "@/shared/hooks/useInterfaceMode.js": "export const useIsOfficeMode=()=>false;",
    };
    await build({
      stdin: {
        resolveDir: desktopRoot,
        contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import {PluginStorePage} from ${source("features/settings/plugins-mcp/PluginStorePage.tsx")};
      import {PluginsSection} from ${source("features/settings/plugins-mcp/PluginsSection.tsx")};
      import {TooltipProvider} from ${source("components/ui/tooltip.tsx")};
      import {usePluginManagementStore} from ${source("features/settings/plugins-mcp/store/pluginManagementStore.ts")};
      window.calls=[];window.refreshed=0;
      const plugin={id:'plugin-creator@lcode-plugins-official',name:'plugin-creator',source:'official',marketplace:'lcode-plugins-official',enabled:true};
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
              if (args.path.endsWith("OpenWorkspacePageThemeHero.js"))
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
      assert.equal(await page.getByRole("menuitem", { name: "删除插件", exact: true }).count(), 0);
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

      await page.evaluate(async () => {
        const catalog = ["demo", "other"].map((name) => ({
          id: name + "@fixture",
          marketplace: "fixture",
          name,
          installed: false,
        }));
        let plugins = [...catalog];
        const overview = await window.service.getPluginsOverview();
        window.service.getPluginsOverview = async () => ({
          ...overview,
          marketplaces: [
            { id: "fixture", name: "Fixture market", source: { source: "directory" } },
          ],
          availablePlugins: [...plugins],
        });
        window.service.describePlugin = async () => ({ components: [], diagnostics: [] });
        window.deletions = [];
        window.additions = [];
        window.service.addPluginMarketplace = async (params) => {
          window.additions.push(params);
          plugins = [...catalog];
          return { diagnostics: [] };
        };
        window.service.removePluginMarketplace = async (params) => {
          window.deletions.push(params);
          if (window.deletions.length === 1) throw Error("fixture delete failed");
          plugins.splice(
            plugins.findIndex((plugin) => plugin.name === params.pluginName),
            1,
          );
          return { diagnostics: [] };
        };
        await window.store.getState().refresh(window.service);
      });
      await page.getByTestId("plugin-store-segment-personal").click();
      const demo = page.locator('[data-testid="plugin-store-card"][data-plugin-id="demo@fixture"]');
      const other = page.locator(
        '[data-testid="plugin-store-card"][data-plugin-id="other@fixture"]',
      );
      await demo.getByTestId("plugin-store-install").waitFor();
      await demo.getByTestId("plugin-store-item-menu").focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "删除插件", exact: true }).click();
      await page.getByRole("button", { name: "取消", exact: true }).click();
      assert.equal(await demo.count(), 1);
      assert.equal(await page.evaluate(() => window.deletions.length), 0);

      await demo.click();
      const detail = page.getByTestId("plugin-store-detail");
      await detail.getByTestId("plugin-store-item-menu").click();
      await page.getByRole("menuitem", { name: "删除插件", exact: true }).click();
      const confirm = page.getByRole("button", { name: "删除插件", exact: true });
      await confirm.click();
      await page.getByText("fixture delete failed").waitFor();
      const startStaleOverview = () =>
        page.evaluate(async () => {
          const readOverview = window.service.getPluginsOverview;
          const staleOverview = await readOverview();
          window.service.getPluginsOverview = () => {
            window.service.getPluginsOverview = readOverview;
            return new Promise((resolve) => {
              window.finishStaleOverview = () => resolve(staleOverview);
            });
          };
          void window.store.getState().refresh(window.service);
        });
      await startStaleOverview();
      await confirm.click();
      await page.waitForFunction(() => window.deletions.length === 2);
      await page.evaluate(() => window.finishStaleOverview());
      await other.waitFor();
      assert.equal(await demo.count(), 0);
      assert.equal(await detail.count(), 0);
      await page.getByTestId("plugin-store-search").fill("demo");
      assert.equal(await demo.count(), 0);
      assert.deepEqual(await page.evaluate(() => window.deletions), [
        {
          marketplace: "fixture",
          pluginName: "demo",
          workspacePath: "/fixture",
          workspaceIdentity: "fixture-id",
        },
        {
          marketplace: "fixture",
          pluginName: "demo",
          workspacePath: "/fixture",
          workspaceIdentity: "fixture-id",
        },
      ]);

      const search = page.getByTestId("plugin-store-search");
      await search.fill("unrelated search");
      await page.getByTestId("plugin-store-create").click();
      await page.getByTestId("plugin-store-add-source-menu-item").click();
      const sourceInput = page.getByTestId("plugin-store-add-source-input");
      await sourceInput.fill("/fixture/market");
      await startStaleOverview();
      await page.getByTestId("plugin-store-add-source-submit").click();
      await page.waitForFunction(() => window.additions.length === 1);
      await page.evaluate(() => window.finishStaleOverview());
      await demo.waitFor();
      await other.waitFor();
      assert.equal(await search.inputValue(), "");
      assert.equal(await sourceInput.count(), 0);
      assert.deepEqual(await page.evaluate(() => window.additions), [
        {
          workspacePath: "/fixture",
          workspaceIdentity: "fixture-id",
          source: "/fixture/market",
        },
      ]);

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
