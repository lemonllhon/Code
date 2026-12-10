import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { _electron } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";
import {
  assertDirectUpdatePendingCacheAfterStartup,
  seedDirectUpdatePendingCache,
} from "./direct-update-cache-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const runWindowsScenarios = process.platform === "win32";

test(
  "Electron 从旧版本直升最新版本，支持完整包和差量下载",
  { skip: !runWindowsScenarios && process.platform !== "darwin", timeout: 90_000 },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "direct-update-e2e-"));
    const blockSize = 128 * 1024;
    const block = (byte) => Buffer.alloc(blockSize, byte);
    const oldBlocks = [block(1), block(2), block(3)];
    const newBlocks = [oldBlocks[0], block(4), oldBlocks[2]];
    const bytes = Buffer.concat(newBlocks);
    const sha512 = createHash("sha512").update(bytes).digest("base64");
    const range = `bytes=${blockSize}-${2 * blockSize - 1}`;
    const makeBlockMap = (blocks) =>
      gzipSync(
        JSON.stringify({
          version: "2",
          files: [
            {
              name: "file",
              offset: 0,
              sizes: blocks.map((block) => block.length),
              checksums: blocks.map((block) => createHash("sha512").update(block).digest("base64")),
            },
          ],
        }),
      );
    let differential;
    let isMac = false;
    const macArch = process.arch === "arm64" ? "arm64" : "x64";
    const artifactPath = (version) =>
      isMac
        ? `/api/v1/releases/download/v${version}/LCode-${version}-mac-${macArch}.dmg`
        : `/LCode-${version}-win-x64.exe`;
    let latest = "4.0.0";
    let advanceAfterDiscovery = false;
    let manifestGate;
    let manifestEntered;
    let rangeGate;
    const requests = [];
    const server = createServer(async (request, response) => {
      const url = new URL(request.url, "http://localhost");
      requests.push({ path: url.pathname, range: request.headers.range });
      if (url.pathname === "/manifest") {
        if (requests.filter(({ path }) => path === "/manifest").length > 1) {
          manifestEntered();
          await manifestGate;
        }
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            version: latest,
            files: [
              {
                url: artifactPath(latest),
                sha512,
                size: bytes.length,
                ...(differential && latest === "8.12.3" ? { lcodeBlockMap: true } : {}),
              },
            ],
          }),
        );
        if (advanceAfterDiscovery) {
          advanceAfterDiscovery = false;
          latest = "8.12.3";
        }
      } else if (url.pathname === artifactPath(latest)) {
        if (request.headers.range === range) {
          if (isMac) await rangeGate;
          response
            .writeHead(206, {
              "Content-Range": `bytes ${range.slice("bytes=".length)}/${bytes.length}`,
              "Content-Length": blockSize,
            })
            .end(newBlocks[1]);
        } else {
          response.setHeader("content-length", bytes.length);
          response.end(bytes);
        }
      } else if (differential && url.pathname === `${artifactPath("8.12.3")}.blockmap`) {
        response.end(makeBlockMap(newBlocks));
      } else if (
        differential === "delta" &&
        url.pathname === `${artifactPath(isMac ? "3.26.2" : "3.26.0")}.blockmap`
      ) {
        response.end(makeBlockMap(oldBlocks));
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
    const source = resolve(desktopRoot, "src/main/updates/autoUpdater.ts").replaceAll("\\", "/");
    const updaterBuildOptions = {
      stdin: {
        contents: `export * from ${JSON.stringify(source)};`,
        resolveDir: desktopRoot,
      },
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
              contents:
                "globalThis.updateLogs=[];export const logger=Object.fromEntries(['info','debug','warn','error'].map(level=>[level,(...args)=>globalThis.updateLogs.push({level,args:args.map(x=>x instanceof Error?x.stack:x)})]));",
              loader: "js",
            }));
          },
        },
      ],
    };
    const compiled = await Promise.all([
      ...(runWindowsScenarios
        ? [build({ ...updaterBuildOptions, outfile: join(directory, "updater.cjs") })]
        : []),
      build({
        ...updaterBuildOptions,
        outfile: join(directory, "mac-updater.cjs"),
        // Windows CI 可通过真实 Electron 网络与 Renderer 验证 Mac 下载路径。
        define: runWindowsScenarios ? { "process.platform": '"darwin"' } : undefined,
      }),
    ]);
    await build({
      stdin: {
        contents: `import {createRoot} from 'react-dom/client';
          import {useState,useEffect} from 'react';
          import {UpdateStatusDialogController} from ${JSON.stringify(resolve(desktopRoot, "../ui/src/features/app-shell/update-status/UpdateStatusDialogController.tsx"))};
          import {LCodeIntlProvider} from ${JSON.stringify(resolve(desktopRoot, "../ui/src/shared/i18n/IntlProvider.tsx"))};
          const platform={
            getUpdateState:()=>window.fixture.state(),
            onUpdateStateChanged:callback=>window.fixture.onState(callback),
            onUpdateReady:()=>()=>{},
            getAutoUpdatePreferences:()=>window.fixture.preferences(),
            setAutoDownloadAndInstallUpdates:enabled=>window.fixture.setPreferences(enabled),
            downloadUpdate:()=>window.fixture.download()
          };
          function Fixture(){
            const [state,setState]=useState(null);
            useEffect(()=>{const dispose=platform.onUpdateStateChanged(setState);platform.getUpdateState().then(setState);return dispose},[]);
            return <LCodeIntlProvider initialLocale="zh-CN"><UpdateStatusDialogController
              platform={platform} version={null} updateState={state} open={true}
              onOpenChange={()=>{}} edgeToEdge/></LCodeIntlProvider>;
          }
          createRoot(document.querySelector('#root')).render(<Fixture/>);`,
        resolveDir: desktopRoot,
        loader: "tsx",
      },
      outfile: join(directory, "renderer.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      tsconfig: resolve(desktopRoot, "../ui/tsconfig.json"),
      loader: { ".svg": "dataurl", ".png": "dataurl", ".gif": "dataurl" },
      plugins: [
        {
          name: "workspace-shared",
          setup(builder) {
            builder.onResolve({ filter: /^@lcode\/shared$/ }, () => ({
              path: resolve(desktopRoot, "../shared/src/index.ts"),
            }));
          },
        },
      ],
    });
    for (const output of compiled.flatMap((result) => Object.values(result.metafile.outputs))) {
      assert.ok(
        !output.imports.some(({ external, path }) => external && path.startsWith("@lcode/")),
      );
    }
    await writeFile(
      join(directory, "preload.cjs"),
      `const {contextBridge,ipcRenderer}=require('electron');
       contextBridge.exposeInMainWorld('fixture',{
         check:()=>ipcRenderer.invoke('fixture:check'),
         download:()=>ipcRenderer.invoke('lcode:download-update'),
         state:()=>ipcRenderer.invoke('fixture:state'),
         preferences:()=>ipcRenderer.invoke('fixture:preferences'),
         setPreferences:enabled=>ipcRenderer.invoke('fixture:set-preferences',enabled),
         onState:callback=>{const listener=(_event,state)=>callback(state);ipcRenderer.on('lcode:update-state-changed',listener);return()=>ipcRenderer.removeListener('lcode:update-state-changed',listener)}
       });`,
    );
    await writeFile(
      join(directory, "index.html"),
      `<!doctype html><meta charset="utf-8">
       <div id="root"></div>
       <script>
         window.fixtureErrors=[];window.addEventListener('error',event=>window.fixtureErrors.push(event.message));
         window.fixture.onState(state=>{window.updateState=state});
       </script><script type="module" src="./renderer.js"></script>`,
    );
    const windowsScenarios = [
      ["1.0.0", "manual"],
      ["3.18.6", "manual"],
      ["3.22.9", "automatic"],
      ["3.25.0", "enable-automatic"],
      ["3.26.0", "delta"],
      ["3.26.1", "missing-map"],
      ["3.26.3", "pending-future"],
    ];
    for (const [version, mode] of [
      ...(runWindowsScenarios ? windowsScenarios : []),
      ["3.26.2", "mac-delta"],
    ]) {
      const automatic = mode === "automatic";
      await t.test(`${version} → 8.12.3 (${mode} 下载前核实)`, async (t) => {
        latest = "4.0.0";
        isMac = mode === "mac-delta";
        differential = isMac ? "delta" : mode === "delta" || mode === "missing-map" ? mode : null;
        advanceAfterDiscovery = automatic;
        let releaseManifest;
        manifestGate = new Promise((resolve) => (releaseManifest = resolve));
        const preflightEntered = new Promise((resolve) => (manifestEntered = resolve));
        let releaseRange;
        rangeGate = new Promise((resolve) => (releaseRange = resolve));
        requests.length = 0;
        const profile = join(directory, version);
        const userData = join(profile, "user-data");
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
           app.setPath('userData',${JSON.stringify(userData)});
           app.disableHardwareAcceleration();
           Object.defineProperty(app,'isPackaged',{value:true});
           const nativeUpdater=require('electron-updater').autoUpdater;
           globalThis.nativeUpdater=nativeUpdater;
           nativeUpdater.updateConfigPath=${JSON.stringify(join(profile, "app-update.yml"))};
           const update=require(${JSON.stringify(join(directory, isMac ? "mac-updater.cjs" : "updater.cjs"))});
           globalThis.update=update;
           let autoDownloads=${automatic};
           app.whenReady().then(async()=>{
             const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,sandbox:true,
               preload:${JSON.stringify(join(directory, "preload.cjs"))}}});
             ipcMain.handle('fixture:check',()=>update.checkForUpdateMenuClick(win));
             ipcMain.handle('fixture:state',()=>update.getAutoUpdaterState());
             ipcMain.handle('fixture:preferences',()=>({autoDownloadAndInstallUpdates:autoDownloads}));
             ipcMain.handle('fixture:set-preferences',(_event,enabled)=>{autoDownloads=enabled});
             await win.loadFile(${JSON.stringify(join(directory, "index.html"))});
             await update.initAutoUpdater({updateFeedSource:{url:${JSON.stringify(manifestUrl)}},
               settingService:{get:async()=>({autoDownloadAndInstallUpdates:autoDownloads}),update:async()=>{}}});
           });`,
        );
        const env = { ...process.env, LOCALAPPDATA: join(profile, "local-appdata") };
        const updaterCacheDir = join(env.LOCALAPPDATA, "fixture-updater");
        if (differential) {
          const baseline = isMac ? join(userData, "updates", `mac-${version}`) : updaterCacheDir;
          await mkdir(baseline, { recursive: true });
          const baseName = isMac ? artifactPath(version).split("/").at(-1) : "installer.exe";
          await writeFile(join(baseline, baseName), Buffer.concat(oldBlocks));
        }
        await seedDirectUpdatePendingCache({ mode, version, updaterCacheDir, bytes, sha512 });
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
        await page
          .locator("#root button")
          .first()
          .waitFor({ timeout: 5_000 })
          .catch(async (error) => {
            throw new Error(
              JSON.stringify(
                await page.evaluate(() => ({
                  errors: window.fixtureErrors,
                  text: document.body.innerText,
                })),
              ),
              { cause: error },
            );
          });
        const waitForState = async (kind, target) => {
          await page.waitForFunction(
            ([kind, version]) => {
              return window.updateState?.kind === kind && window.updateState.version === version;
            },
            [kind, target],
          );
        };
        if (!automatic) {
          await waitForState("update-available", "4.0.0");
          await assertDirectUpdatePendingCacheAfterStartup({ mode, updaterCacheDir });
          latest = "8.12.3";
          // 直接点击下载，不先手动检查；旧提示必须在发出安装包请求之前被替换。
          if (mode === "enable-automatic") await page.getByRole("checkbox").click();
          else await page.getByRole("button", { name: "下载更新", exact: true }).click();
        }
        await preflightEntered;
        await page.waitForFunction(() => window.updateState?.enabled === false);
        // IPC 状态先到，React 提交随后完成；等待真实按钮状态，不能把收到广播当成已渲染。
        await page.waitForFunction(() => {
          const buttons = [...document.querySelectorAll("#root button")].filter((button) =>
            ["下载更新", "跳过此版本"].includes(button.textContent?.trim()),
          );
          return buttons.length === 2 && buttons.every((button) => button.disabled);
        });
        assert.equal(
          await page.getByRole("button", { name: "下载更新", exact: true }).isDisabled(),
          true,
        );
        assert.equal(
          await page.getByRole("button", { name: "跳过此版本", exact: true }).isDisabled(),
          true,
        );
        assert.equal(requests.filter(({ path }) => path !== "/manifest").length, 0);
        releaseManifest();
        if (isMac) {
          try {
            await page.getByText("0.0MB / 0.1MB", { exact: true }).waitFor({ timeout: 5_000 });
            const state = await page.evaluate(() => window.updateState);
            assert.equal(state.transferredBytes, 0);
            assert.equal(state.totalBytes, blockSize);
          } finally {
            releaseRange();
          }
        }
        await waitForState("update-downloaded", "8.12.3");
        assert.equal(requests.filter(({ path }) => path === "/manifest").length, 2);
        const downloads = requests.filter(({ path }) => path !== "/manifest");
        const target = artifactPath("8.12.3");
        const maps = [`${artifactPath(version)}.blockmap`, `${target}.blockmap`];
        if (!isMac) maps.reverse();
        assert.deepEqual(
          downloads,
          mode === "pending-future"
            ? []
            : differential
              ? [
                  ...maps.map((path) => ({ path, range: undefined })),
                  { path: target, range: differential === "delta" ? range : undefined },
                ]
              : [{ path: target, range: undefined }],
        );
        const downloaded = isMac
          ? join(userData, "updates", "mac-8.12.3", target.split("/").at(-1))
          : await electron.evaluate(() => globalThis.nativeUpdater.installerPath);
        assert.ok(
          downloaded?.startsWith(profile),
          JSON.stringify(
            await electron.evaluate(() => ({
              downloaded: globalThis.nativeUpdater.installerPath,
              logs: globalThis.updateLogs,
            })),
            null,
            2,
          ),
        );
        assert.deepEqual(await readFile(downloaded), bytes);
      });
    }
  },
);
