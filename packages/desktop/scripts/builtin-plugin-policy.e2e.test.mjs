import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";
import { resolveLCodePlugins } from "../../../apps/lcode-cli/packages/bootstrap/src/plugins.ts";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const uiRoot = resolve(desktopRoot, "../ui");
const modulePath = (path) => JSON.stringify(join(uiRoot, "src", path).replaceAll("\\", "/"));

test(
  "内置插件可停用不可卸载，立即使用与高级信息展示真实 Lemon cache root（桌面与手机）",
  { timeout: 60_000 },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "builtin-plugin-policy-"));
    let browser, server;
    t.after(async () => {
      await browser?.close();
      await new Promise((done) => (server ? server.close(done) : done()));
      await cleanupFixtureDirectory(directory);
    });
    const plugins = resolveLCodePlugins({
      env: {},
      workingDirectory: directory,
      userConfigPath: join(directory, "config.json"),
      pluginStorageRoot: join(directory, "plugins"),
    }).plugins;
    const plugin = plugins.find((p) => p.name === "computer-use");
    const manifest = JSON.parse(
      await readFile(join(plugin.rootPath, ".lcode-plugin/plugin.json"), "utf8"),
    );
    assert.equal(manifest.version, "0.1.1");
    assert.equal(manifest.author.name, "Lemon");
    assert.ok(plugin.rootPath.includes(join("cache", "lcode-plugins-official")));
    await build({
      stdin: {
        resolveDir: desktopRoot,
        contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import {PluginStoreItemMenu} from ${modulePath("features/settings/plugins-mcp/PluginStoreCard.tsx")};
      import {PluginStoreDetailView,PluginStoreAdvancedSection} from ${modulePath("features/settings/plugins-mcp/PluginStoreDetailView.tsx")};
      import {PluginDetailRow} from ${modulePath("features/settings/plugins-mcp/InstalledPluginManagement.tsx")};
      import {TooltipProvider} from ${modulePath("components/ui/tooltip.tsx")};
      window.actions=[];const root=createRoot(document.getElementById('root'));
      const base={id:${JSON.stringify(plugin.id)},name:'computer-use',marketplace:'lcode-plugins-official',installed:true,restorable:false,orphaned:false,info:{source:'official',enabled:true}};
      const actions={operationId:null,onInstall:()=>{},onUpdate:()=>{},onUninstall:id=>window.actions.push(['uninstall',id]),onSetEnabled:(id,value)=>window.actions.push(['enabled',id,value])};
      window.renderMenu=(personal=false)=>root.render(React.createElement(TooltipProvider,null,React.createElement(PluginStoreItemMenu,{item:personal?{...base,id:'computer-use@personal',info:{source:'marketplace',enabled:true}}:base,actions})));
      window.renderDetail=()=>root.render(React.createElement(TooltipProvider,null,React.createElement(PluginStoreDetailView,{
        item:{...base,listing:{displayName:'电脑控制',examplePrompts:['打开计算器']}},actions,onRetryDescribe:()=>{},onUsePrompt:(item,prompt)=>window.actions.push(['use',item.id,prompt]),
        advanced:React.createElement(PluginStoreAdvancedSection,null,React.createElement(PluginDetailRow,{label:'根路径',value:${JSON.stringify(plugin.rootPath)}}))
      })));
      window.renderMenu();
    `,
      },
      outfile: join(directory, "fixture.js"),
      bundle: true,
      platform: "browser",
      format: "iife",
      jsx: "automatic",
      tsconfig: join(uiRoot, "tsconfig.json"),
      define: { "process.env.NODE_ENV": '"test"', "import.meta.env.PROD": "false" },
      loader: { ".png": "dataurl", ".svg": "dataurl" },
      plugins: [
        {
          name: "intl-port",
          setup(builder) {
            builder.onResolve({ filter: /OpenWorkspacePageThemeHero\.js$/ }, () => ({
              path: "theme-hero",
              namespace: "theme-port",
            }));
            builder.onLoad({ filter: /.*/, namespace: "theme-port" }, () => ({
              contents: "export const ThemeHeroVisual=()=>null;",
              loader: "js",
            }));
            builder.onResolve({ filter: /^@\/shared\/i18n\/IntlProvider\.js$/ }, () => ({
              path: "intl",
              namespace: "ports",
            }));
            builder.onLoad({ filter: /.*/, namespace: "ports" }, () => ({
              contents: `import messages from ${modulePath("shared/i18n/locales/zh-CN.ts")}; export const useLCodeIntl=()=>({locale:'zh-CN',intl:{formatMessage:({id})=>messages[id]??id}});`,
              loader: "js",
              resolveDir: desktopRoot,
            }));
          },
        },
      ],
    });
    const bundle = await readFile(join(directory, "fixture.js"));
    server = createServer((req, res) => {
      res.setHeader(
        "Content-Type",
        req.url === "/fixture.js" ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
      );
      res.end(
        req.url === "/fixture.js"
          ? bundle
          : '<!doctype html><div id="root"></div><script src="/fixture.js"></script>',
      );
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    browser = await chromium.launch({ headless: true });
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.getByTestId("plugin-store-item-menu").click();
      const uninstall = page.getByTestId("plugin-store-menu-uninstall");
      assert.equal(await uninstall.count(), 0);
      assert.match(await page.getByTestId("plugin-store-menu-enabled").textContent(), /停用/);
      await page.getByTestId("plugin-store-menu-enabled").click();
      assert.deepEqual(await page.evaluate(() => window.actions), [["enabled", plugin.id, false]]);
      await page.evaluate(() => window.renderMenu(true));
      await page.getByTestId("plugin-store-item-menu").click();
      assert.equal(await uninstall.getAttribute("aria-disabled"), null);
      await uninstall.click();
      await page.evaluate(() => window.renderDetail());
      await page
        .getByTestId("plugin-store-detail")
        .waitFor({ timeout: 3000 })
        .catch(() => {
          throw new Error(JSON.stringify(errors));
        });
      assert.equal(await page.getByTestId("plugin-store-try-now").textContent(), "立即使用");
      await page.getByTestId("plugin-store-item-menu").click();
      assert.equal(await uninstall.count(), 0);
      assert.match(await page.getByTestId("plugin-store-menu-enabled").textContent(), /停用/);
      await page.keyboard.press("Escape");
      await page.getByTestId("plugin-store-try-now").click();
      const advanced = page.getByRole("button", { name: "高级信息", exact: true });
      await advanced.press("Enter");
      assert.equal(await advanced.getAttribute("aria-expanded"), "true");
      assert.equal(
        await page.getByText(plugin.rootPath, { exact: true }).textContent(),
        plugin.rootPath,
      );
      assert.deepEqual(await page.evaluate(() => window.actions), [
        ["enabled", plugin.id, false],
        ["uninstall", "computer-use@personal"],
        ["use", plugin.id, ""],
      ]);
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
