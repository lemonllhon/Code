import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { createServer } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const uiRoot = resolve(desktopRoot, "../ui");
const source = (path) => JSON.stringify(join(uiRoot, "src", path).replaceAll("\\", "/"));
const newIcons = [
  "browser-use",
  "computer-use",
  "skill-creator",
  "lcode-guide",
  "lemon-workflow",
  "lemon-video-studio",
];

test(
  "内置与插件自带图标在桌面和手机正常加载，保留完整身份隔离与主题表现",
  { timeout: 60000 },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "builtin-plugin-icons-"));
    let browser, server;
    t.after(async () => {
      await browser?.close();
      await server?.close();
      await cleanupFixtureDirectory(directory);
    });
    await build({
      stdin: {
        resolveDir: desktopRoot,
        contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import {PluginIcon} from ${source("components/PluginIcon.tsx")};
      import {PluginStoreAvatar} from ${source("settings/PluginStoreAvatar.tsx")};
      import {resolvePluginIconSource,isTrustedPluginIconSource} from ${source("lib/pluginIconSource.ts")};
      import {buildSessionPluginIconMap} from ${source("v4/pluginReferenceIconProjection.ts")};
      import {buildStoreItems} from ${source("settings/pluginStoreListing.ts")};
      import {THEME_OPTIONS} from ${source("themeConfig.ts")};
      import {DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,LCODE_NODE_REPL_HOST_PLUGIN_ID,lcodePluginIdAliases} from '@lcode/shared';
      const names={'browser-use':'浏览器操作','computer-use':'电脑控制','skill-creator':'技能创建器','lcode-guide':'LCode 使用指南','lemon-workflow':'Lemon 工作流','lemon-video-studio':'Lemon 视频工坊','plugin-creator':'插件创建器','documents':'文档','pdf':'PDF','presentations':'演示文档','spreadsheets':'电子表格','image-search':'搜图'};
      const rows=[...DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,'lemon-video-studio@lcode-plugins-official'].filter(id=>id!==LCODE_NODE_REPL_HOST_PLUGIN_ID).map(id=>({id,name:id.split('@')[0],listing:{icon:'https://example.invalid/unexpected.png'}}));
      const sessionIcons=buildSessionPluginIconMap('session',rows.map(row=>({pluginId:row.id})));
      window.fixture={rows,resolvePluginIconSource,isTrustedPluginIconSource,lcodePluginIdAliases,sessionIcons,themes:THEME_OPTIONS.filter(t=>t.base!=='dynamic'),workspaceIcons:buildSessionPluginIconMap('workspace',rows.map(row=>({pluginId:row.id})))};
      createRoot(document.getElementById('root')).render(React.createElement('main',{className:'grid grid-cols-2 gap-4 p-6 sm:grid-cols-3 lg:grid-cols-6'},...rows.map(item=>React.createElement('article',{'data-plugin-id':item.id,key:item.id,className:'flex flex-col items-center gap-4 rounded-xl bg-card p-4'},React.createElement(PluginStoreAvatar,{item,className:'size-16'}),React.createElement('span',{className:'text-ui-base font-medium'},names[item.name]),React.createElement('div',{className:'flex items-center gap-3'},React.createElement(PluginStoreAvatar,{item,className:'size-9'}),React.createElement(PluginIcon,{pluginId:item.id,src:sessionIcons.get(item.id),className:'size-6'}))))));
      const personalId='project-helper@fixture';
      const svg='data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>');
      const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKZ0AAAAASUVORK5CYII=';
      const catalog={marketplaces:[],marketplaceAvailabilityKnown:true,installedPlugins:[],restorableBuiltins:[],availablePlugins:[{id:personalId,name:'project-helper',marketplace:'fixture',installed:false,listing:{icon:svg}}]};
      const [preview]=buildStoreItems({...catalog,plugins:[]});
      const [installed]=buildStoreItems({...catalog,plugins:[{id:personalId,name:'project-helper',marketplace:'fixture',source:'cache',enabled:false,packageIcon:png}]});
      const personalIcons=buildSessionPluginIconMap('session',[{pluginId:personalId,icon:png}]);
      const personalRoot=createRoot(document.getElementById('personal'));
      window.fixture.renderPersonal=(icon)=>personalRoot.render(React.createElement(React.Fragment,null,
        React.createElement(PluginStoreAvatar,{item:preview,className:'size-9'}),
        React.createElement(PluginStoreAvatar,{item:installed,className:'size-9'}),
        React.createElement(PluginIcon,{src:personalIcons.get(personalId),className:'size-6'}),
        React.createElement('span',{id:'updated'},React.createElement(PluginIcon,{src:icon,className:'size-6'}))));
      window.fixture.renderPersonal('data:image/png;base64,'+btoa('invalid image'));
      window.fixture.updatePersonal=()=>window.fixture.renderPersonal(svg);
    `,
      },
      outfile: join(directory, "fixture.js"),
      bundle: true,
      platform: "browser",
      format: "iife",
      jsx: "automatic",
      tsconfig: join(uiRoot, "tsconfig.json"),
      define: { "process.env.NODE_ENV": '"test"' },
      loader: { ".png": "dataurl", ".svg": "dataurl" },
    });
    await writeFile(
      join(directory, "index.html"),
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="/@fs/${join(uiRoot, "src/styles.css").replaceAll("\\", "/")}"></head><body class="bg-background text-foreground"><div id="root"></div><div id="personal"></div><script src="/fixture.js"></script></body></html>`,
    );
    server = await createServer({
      configFile: false,
      root: directory,
      cacheDir: join(directory, "vite-cache"),
      logLevel: "error",
      plugins: [tailwindcss()],
      server: { host: "127.0.0.1", port: 0, fs: { allow: [resolve(desktopRoot, "../..")] } },
      optimizeDeps: { noDiscovery: true },
    });
    await server.listen();
    browser = await chromium.launch({ headless: true });
    const artifacts = join(desktopRoot, ".e2e-artifacts/builtin-plugin-icons");
    await mkdir(artifacts, { recursive: true });
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(10000);
      const errors = [],
        externalRequests = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("https://**/*", (route) => {
        externalRequests.push(route.request().url());
        return route.abort();
      });
      await page.goto(server.resolvedUrls.local[0]);
      await page.waitForFunction(() => window.fixture);
      await page.waitForFunction(() => document.querySelector("#updated svg"));
      await page.evaluate(() => window.fixture.updatePersonal());
      await page.waitForFunction(() => {
        const images = [...document.querySelectorAll("#personal img")];
        return images.length === 4 && images.every((img) => img.complete && img.naturalWidth > 0);
      });
      assert.deepEqual(
        await page
          .locator("#personal img")
          .evaluateAll((images) => images.map((img) => img.naturalWidth)),
        [8, 1, 1, 8],
      );
      const facts = await page.evaluate((names) => {
        const f = window.fixture;
        return {
          newSources: names.map((name) =>
            f.resolvePluginIconSource(f.rows.find((row) => row.name === name).id),
          ),
          aliasesMatch: f.rows.every((row) =>
            f
              .lcodePluginIdAliases(row.id)
              .every((id) => f.resolvePluginIconSource(id) === f.resolvePluginIconSource(row.id)),
          ),
          personalMatches: names.map(
            (name) => f.resolvePluginIconSource(name + "@personal") ?? null,
          ),
          sessionCount: f.sessionIcons.size,
          workspaceCount: f.workspaceIcons.size,
          unsafeAllowed: [
            "file:///tmp/icon.svg",
            "http://example.invalid/icon.svg",
            "javascript:alert(1)",
            "data:image/svg+xml,<svg/>",
            "data:text/html;base64,PGh0bWw+",
            "assets/custom.svg",
          ].some((src) => f.isTrustedPluginIconSource(src)),
          themes: f.themes,
        };
      }, newIcons);
      for (const src of facts.newSources) assert.match(src ?? "", /^data:image\/svg\+xml/u);
      assert.equal(new Set(facts.newSources).size, newIcons.length);
      assert.equal(facts.aliasesMatch, true);
      assert.deepEqual(facts.personalMatches, Array(newIcons.length).fill(null));
      assert.equal(facts.sessionCount, 12);
      assert.equal(facts.workspaceCount, 0);
      assert.equal(facts.unsafeAllowed, false);
      assert.equal(
        await page.evaluate(() =>
          [...window.fixture.sessionIcons.values()].every((src) =>
            window.fixture.isTrustedPluginIconSource(src),
          ),
        ),
        true,
      );
      for (const theme of facts.themes) {
        await page.evaluate(
          (theme) =>
            (document.documentElement.className =
              (theme.base === "dark" ? "dark " : "") + "theme-" + theme.id),
          theme,
        );
        await page.waitForFunction(
          () =>
            document.querySelectorAll("article img").length === 36 &&
            [...document.querySelectorAll("article img")].every(
              (img) => img.complete && img.naturalWidth > 0,
            ),
        );
        assert.equal(await page.locator("article img").count(), 36);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
        if (width === 1280 && ["zai-light", "zai-dark"].includes(theme.id))
          await page.screenshot({ path: join(artifacts, theme.id + ".png"), fullPage: true });
      }
      assert.deepEqual(externalRequests, []);
      assert.deepEqual(errors, []);
      if (width === 1280) {
        await page.evaluate((names) => {
          document.documentElement.className = "theme-zai-light";
          for (const row of document.querySelectorAll("article")) {
            if (!names.includes(row.dataset.pluginId.split("@")[0])) row.remove();
          }
          document.querySelector("main").style.gridTemplateColumns =
            "repeat(" + names.length + ",minmax(0,1fr))";
        }, newIcons);
        await page.locator("main").screenshot({ path: join(artifacts, "new-icons.png") });
      }
      await page.close();
    }
    for (const name of newIcons) {
      const svg = await readFile(join(uiRoot, "src/assets/plugin-icons", name + ".svg"), "utf8");
      assert.match(svg, /viewBox="0 0 64 64"/u);
      assert.doesNotMatch(svg, /<(?:script|foreignObject|text|image)\b|(?:href|onload)=|zcode/iu);
    }
  },
);
