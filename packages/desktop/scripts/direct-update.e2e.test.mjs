import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { _electron } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");

test(
  "Windows Electron 从多个旧版本直接获取最新完整包，历史资产全部不可用",
  { skip: process.platform !== "win32", timeout: 60_000 },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "direct-update-e2e-"));
    const bytes = Buffer.from("fixture full installer; never execute this file");
    const sha512 = createHash("sha512").update(bytes).digest("base64");
    let latest = "4.0.0";
    const requests = [];
    const server = createServer((request, response) => {
      const url = new URL(request.url, "http://localhost");
      requests.push({ path: url.pathname, range: request.headers.range });
      if (url.pathname === "/manifest") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            version: latest,
            files: [{ url: `/LCode-${latest}-win-x64.exe`, sha512, size: bytes.length }],
          }),
        );
      } else if (url.pathname === `/LCode-${latest}-win-x64.exe`) {
        response.setHeader("content-length", bytes.length);
        response.end(bytes);
      } else {
        response.writeHead(404).end();
      }
    });
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await cleanupFixtureDirectory(directory);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const manifestUrl = `http://127.0.0.1:${server.address().port}/manifest`;
    const source = resolve(desktopRoot, "src/main/autoUpdater.ts").replaceAll("\\", "/");
    const compiled = await build({
      stdin: {
        contents: `export * from ${JSON.stringify(source)};`,
        resolveDir: desktopRoot,
      },
      outfile: join(directory, "updater.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      packages: "external",
      metafile: true,
      plugins: [
        {
          name: "isolated-updater-io",
          setup(builder) {
            builder.onResolve({ filter: /^@lcode\/(shared|model-option-map)$/ }, ({ path }) => ({
              path: resolve(desktopRoot, `../${path.slice("@lcode/".length)}/src/index.ts`),
            }));
            builder.onResolve({ filter: /^\.\/logger\.js$/ }, () => ({
              path: "logger",
              namespace: "fixture",
            }));
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
              contents: "export const logger={info(){},debug(){},warn(){},error(){}};",
              loader: "js",
            }));
          },
        },
      ],
    });
    for (const output of Object.values(compiled.metafile.outputs)) {
      assert.ok(
        !output.imports.some(({ external, path }) => external && path.startsWith("@lcode/")),
      );
    }
    await writeFile(
      join(directory, "preload.cjs"),
      `const {contextBridge,ipcRenderer}=require('electron');
       contextBridge.exposeInMainWorld('fixture',{
         check:()=>ipcRenderer.invoke('fixture:check'),
         download:()=>ipcRenderer.invoke('lcode:download-update')
       });`,
    );
    await writeFile(
      join(directory, "index.html"),
      `<!doctype html><meta charset="utf-8">
       <button id="check">检查更新</button><button id="download">下载更新</button>
       <script>
         document.querySelector('#check').onclick=()=>window.fixture.check();
         document.querySelector('#download').onclick=()=>window.fixture.download();
       </script>`,
    );
    for (const version of ["1.0.0", "3.18.6", "3.22.9"]) {
      await t.test(`${version} → 8.12.3`, async (t) => {
        latest = "4.0.0";
        requests.length = 0;
        const profile = join(directory, version);
        await mkdir(profile);
        await writeFile(
          join(profile, "package.json"),
          JSON.stringify({ name: "direct-update-fixture", version, main: "main.cjs" }),
        );
        await writeFile(join(profile, "app-update.yml"), "updaterCacheDirName: fixture-updater\n");
        await writeFile(
          join(profile, "main.cjs"),
          `const {app,BrowserWindow,ipcMain}=require('electron');
           process.on('uncaughtException',error=>{console.error(error);app.exit(1)});
           process.on('unhandledRejection',error=>{console.error(error);app.exit(1)});
           app.setPath('userData',${JSON.stringify(join(profile, "user-data"))});
           app.disableHardwareAcceleration();
           Object.defineProperty(app,'isPackaged',{value:true});
           const nativeUpdater=require('electron-updater').autoUpdater;
           nativeUpdater.updateConfigPath=${JSON.stringify(join(profile, "app-update.yml"))};
           const update=require(${JSON.stringify(join(directory, "updater.cjs"))});
           globalThis.update=update;
           app.whenReady().then(async()=>{
             const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,sandbox:true,
               preload:${JSON.stringify(join(directory, "preload.cjs"))}}});
             ipcMain.handle('fixture:check',()=>update.checkForUpdateMenuClick(win));
             await win.loadFile(${JSON.stringify(join(directory, "index.html"))});
             await update.initAutoUpdater({updateFeedSource:{url:${JSON.stringify(manifestUrl)}}});
           });`,
        );
        const env = { ...process.env, LOCALAPPDATA: join(profile, "local-appdata") };
        delete env.ELECTRON_RUN_AS_NODE;
        delete env.NODE_OPTIONS;
        const electron = await _electron.launch({
          executablePath: require("electron"),
          args: [profile],
          env,
          timeout: 15_000,
        });
        t.after(() => electron.close());
        assert.equal(await electron.evaluate(({ app }) => app.getVersion()), version);
        const page = await electron.firstWindow();
        const waitForState = async (kind, target) => {
          await page.waitForFunction(
            async ([kind, version]) => {
              const state = await window.fixtureState();
              return state.kind === kind && state.version === version;
            },
            [kind, target],
          );
        };
        await page.exposeFunction("fixtureState", () =>
          electron.evaluate(() => globalThis.update.getAutoUpdaterState()),
        );
        await waitForState("update-available", "4.0.0");
        latest = "8.12.3";
        await page.locator("#check").click();
        await waitForState("update-available", "8.12.3");
        await page.locator("#download").click();
        await waitForState("update-downloaded", "8.12.3");
        const downloads = requests.filter(({ path }) => path !== "/manifest");
        assert.deepEqual(downloads, [{ path: "/LCode-8.12.3-win-x64.exe", range: undefined }]);
        const downloaded = join(
          profile,
          "local-appdata/fixture-updater/pending/LCode-8.12.3-win-x64.exe",
        );
        assert.deepEqual(await readFile(downloaded), bytes);
      });
    }
  },
);
