import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";
import { startWorkflowProgressBrowser } from "../../web/test/workflow-execution-progress-browser.mjs";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";
import { checkBusyMove, checkWindowRoundTrip } from "./browser-guest-window-cases.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");

test(
  "worktree Agent newTab preserves the page across busy moves, window changes and redocking",
  { timeout: 120_000 },
  async (t) => {
    const { port } = await startWorkflowProgressBrowser(t);
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "guest-admission-"));
    let electron;
    t.after(async () => {
      if (electron) {
        await electron
          .evaluate(({ BrowserWindow }) => {
            globalThis.manager?.disposeAll();
            globalThis.screenshots?.coordinator.dispose();
            for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.destroy();
          })
          .catch(() => {});
        await electron.close();
      }
      await cleanupFixtureDirectory(directory);
    });
    await writeFile(
      join(directory, "preload.cjs"),
      `
    const {contextBridge,ipcRenderer}=require('electron');
    const api={browserViewAttachGuest:p=>ipcRenderer.invoke('fixture:attach',p),browserViewDetachGuest:p=>ipcRenderer.invoke('fixture:detach',p),browserViewCloseTab:p=>ipcRenderer.invoke('fixture:close',p)};
    api.closeToolWindow=id=>ipcRenderer.send('lcode:close-tool-window',id);
    for (const phase of ['Prepare','Release']) {
      const channel='lcode:browser-view-screenshot-surface-'+phase.toLowerCase();
      api['onBrowserViewScreenshotSurface'+phase]=callback=>{
        const handler=(_,payload)=>callback(payload);
        ipcRenderer.on(channel,handler);
        return ()=>ipcRenderer.removeListener(channel,handler);
      };
    }
    api.browserViewScreenshotSurfaceReady=p=>ipcRenderer.send('lcode:browser-view-screenshot-surface-ready',p);
    for(const name of ['Ready','Operation','Visibility','CloseTab','ViewportChanged','GuestAttached','Suspend','Restore'])api['onBrowserView'+name]=callback=>{const handler=(_,p)=>callback(p);ipcRenderer.on(name,handler);return()=>ipcRenderer.removeListener(name,handler)};
    for(const name of ['ReportResidency','SuspendReady','EnsureResident','UpdateViewport'])api['browserView'+name]=async()=>{};
    contextBridge.exposeInMainWorld('lcode',api);
  `,
    );
    const source = JSON.stringify(
      resolve(desktopRoot, "src/main/browser-view/browserGuestManager.ts").replaceAll("\\", "/"),
    );
    const sharedExports = JSON.parse(
      await readFile(resolve(desktopRoot, "../shared/package.json"), "utf8"),
    ).exports;
    await build({
      stdin: {
        resolveDir: desktopRoot,
        contents: `
        import {app,BrowserWindow,ipcMain,session,webContents,nativeImage} from 'electron';
        import {BrowserGuestManager} from ${source};
        import {createDesktopBrowserScreenshots} from './src/main/browser-view/browserScreenshotSurfaceCoordinatorWiring.ts';
        import {installBrowserRestoreBootstrapProtocol} from './src/main/browser-view/browserRestoreBootstrapProtocol.ts';
        import {EMBEDDED_BROWSER_PARTITION} from './src/main/browser-view/browserPartition.ts';
        import * as tools from './src/main/windows/desktopToolWindows.ts';
        import {resolveBrowserOwnerWorkspaceKey} from ${JSON.stringify(resolve(desktopRoot, "src/main/browser-view/browserWorkspaceScope.ts").replaceAll("\\", "/"))};
        import {createBrowserControlMainBridge} from ${JSON.stringify(resolve(desktopRoot, "src/host/workspace-runtime/browserControlMainBridge.ts").replaceAll("\\", "/"))};
        import {createProtocolBrowserControlBroker} from ${JSON.stringify(resolve(desktopRoot, "../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/browser-control-broker.ts").replaceAll("\\", "/"))};
        import {lcodeBrowserExecuteParamsSchema,hostBrowserExecuteRequestResponseSchema,PlatformChannels} from '@lcode/shared';
        process.on('uncaughtException',error=>{console.error(error);app.exit(1)});
        process.on('unhandledRejection',error=>{console.error(error);app.exit(1)});
        app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.disableHardwareAcceleration();
        globalThis.events=[];
        const send=(name,tabId,owner)=>{globalThis.events.push({name,tabId,owner});globalThis.owner.webContents.send(name,{...owner,tabId})};
        const screenshots=globalThis.screenshots=createDesktopBrowserScreenshots({
          fromId:id=>BrowserWindow.fromId(id),
          fromWebContentsId:id=>webContents.fromId(id),
          resolveToolWindow:tools.resolveDesktopToolWindow,
        });
        ipcMain.on(PlatformChannels.BrowserViewScreenshotSurfaceReady,({sender},payload)=>{
          screenshots.coordinator.handleReady({windowId:BrowserWindow.fromWebContents(sender).id,senderWebContentsId:sender.id,payload});
        });
        globalThis.manager=new BrowserGuestManager(
          m=>globalThis.events.push(m),10000,(id,o)=>send('CloseTab',id,o),(id,o)=>send('Ready',id,o),undefined,
          (viewport,owner,tabId)=>globalThis.owner.webContents.send('ViewportChanged',{...owner,tabId,viewport}),
          (png,target)=>nativeImage.createFromBuffer(Buffer.from(png,'base64')).resize(target).toPNG().toString('base64'),
          screenshots.coordinator,
          {},
          screenshots.resolveCaptureWindow,
        );
        const bridge=createBrowserControlMainBridge({postToMain:message=>{
          const params=hostBrowserExecuteRequestResponseSchema.parse(message);
          globalThis.manager.execute({...params,windowId:globalThis.owner.id,workspaceKey:resolveBrowserOwnerWorkspaceKey(params)},params.command).then(result=>bridge.handleResult({requestId:params.requestId,result}));
        }});
        const sessions=new Map(['parent','background'].map(id=>[id,{workspace:{workspacePath:'/fixture/checkouts/'+id,originWorkspacePath:'/fixture/repo',...(id==='background'?{workspaceIdentity:'remote-execution',remoteSessionId:'fixture-attachment'}:{})},deliveryKind:id==='background'?'web-remote-replayable':'desktop-continuous'}]));
        const broker=createProtocolBrowserControlBroker({sessions,requestClient:async(_method,params,schema)=>schema.parse(await bridge.execute(lcodeBrowserExecuteParamsSchema.parse(params)))});
        globalThis.browserCommand=async(sessionId,command)=>{const [backend]=await bridge.list();return broker.execute({sessionId,browserId:backend.id,browserGeneration:backend.generation,command})};
        ipcMain.handle('fixture:attach',(_e,p)=>globalThis.manager.attachGuest(p.key,p.webContentsId,{...p,windowId:globalThis.owner.id}));
        ipcMain.handle('fixture:detach',async (_e,p)=>{
          const allowed=await globalThis.manager.detachGuestBeforeReplacement(p.key,p.webContentsId,globalThis.owner.id,p.preservePageState);
          globalThis.moveDecision?.resolve(allowed);
          return allowed;
        });
        ipcMain.handle('fixture:close',(_e,p)=>globalThis.manager.closeTabFromRenderer({...p,windowId:globalThis.owner.id}));
        app.whenReady().then(async () => {
          installBrowserRestoreBootstrapProtocol(session.fromPartition(EMBEDDED_BROWSER_PARTITION).protocol);
          app.on('browser-window-created',(_,child)=>{
            child.setIgnoreMouseEvents(true);
            child.setOpacity(0);
            child.setSkipTaskbar(true);
            child.setFocusable(false);
          });
          const win = new BrowserWindow({
            show: false, width: 1280, height: 820,
            webPreferences: { preload: ${JSON.stringify(join(directory, "preload.cjs"))}, webviewTag: true, contextIsolation: true, nodeIntegration: false },
          });
          globalThis.owner = win;
          const watchGuest=host=>host.webContents.on('did-attach-webview', (_, guest) => {
            const id = guest.id;
            globalThis.events.push({ name: 'native-attached', id });
            guest.once('destroyed', () => globalThis.events.push({ name: 'native-destroyed', id }));
            win.webContents.send('GuestAttached', { webContentsId: id });
          });
          watchGuest(win);
          tools.configureDesktopToolWindows(win,watchGuest);
          await win.loadURL('http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html?browser-guest&worktree');
        });
        app.on('before-quit',()=>globalThis.manager.disposeAll());app.on('window-all-closed',()=>app.quit());
      `,
      },
      outfile: join(directory, "main.mjs"),
      bundle: true,
      platform: "node",
      format: "esm",
      packages: "external",
      external: ["electron"],
      logLevel: "silent",
      plugins: [
        {
          name: "workspace-entries",
          setup(builder) {
            builder.onResolve({ filter: /(?:^|\/)logger\.js$/ }, () => ({
              path: "logger",
              namespace: "log-port",
            }));
            builder.onLoad({ filter: /.*/, namespace: "log-port" }, () => ({
              contents: "export const logger={info(){},warn(){},debug(){},error(){}};",
              loader: "js",
            }));
            builder.onResolve({ filter: /^@lcode\/shared(?:\/.*)?$/ }, (args) => ({
              path: resolve(
                desktopRoot,
                "../shared",
                sharedExports[args.path.replace("@lcode/shared", ".")],
              ),
            }));
            builder.onResolve({ filter: /^@lcode\/model-option-map$/ }, () => ({
              path: resolve(desktopRoot, "../model-option-map/src/index.ts"),
            }));
            builder.onResolve({ filter: /^@lcode\/contracts$/ }, () => ({
              path: resolve(desktopRoot, "../../apps/lcode-cli/packages/contracts/src/index.ts"),
            }));
          },
        },
      ],
    });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    delete env.NODE_TEST_CONTEXT;
    electron = await _electron.launch({
      executablePath: require("electron"),
      args: [join(directory, "main.mjs")],
      env,
      timeout: 20_000,
    });
    const page = await electron.firstWindow();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.waitForFunction(() => window.__sideRecovery?.metrics().subscribeAttempts === 1);
    const result = await electron.evaluate(() =>
      globalThis.browserCommand("parent", { method: "newTab" }),
    );
    const diagnostic = {
      result,
      errors,
      events: await electron.evaluate(() => globalThis.events),
      metrics: await page.evaluate(() => window.__sideRecovery.metrics()),
      webviews: await page.locator("webview").count(),
    };
    assert.equal(result.ok, true, JSON.stringify(diagnostic));
    assert.equal(await page.locator("webview").count(), 1);
    const nativeLifecycle = () =>
      electron.evaluate(() =>
        globalThis.events.filter((event) => event.name?.startsWith("native-")),
      );
    const firstGuest = await page.locator("webview").evaluate((view) => view.getWebContentsId());
    assert.deepEqual(await nativeLifecycle(), [{ name: "native-attached", id: firstGuest }]);
    // 冷恢复期间先完成原项目的挂接，执行目录就绪后必须沿用同一节点。
    assert.equal(await page.evaluate(() => window.__sideRecovery.metrics().pending), true);
    await page.evaluate(() => window.__sideRecovery.ready());
    await page.waitForFunction(() => window.__sideRecovery.metrics().path);
    assert.equal(
      await page.locator("webview").evaluate((view) => view.getWebContentsId()),
      firstGuest,
    );
    const tabId = result.tab.tabId;
    const navigation = await electron.evaluate(
      (_, { id, url }) =>
        globalThis.browserCommand("parent", {
          method: "navigate",
          tabId: id,
          url,
        }),
      {
        id: tabId,
        url: `http://127.0.0.1:${port}/test/fixtures/browser-guest-probe.html#guest-admission`,
      },
    );
    assert.equal(navigation.ok, true, JSON.stringify(navigation));
    const evaluation = await electron.evaluate(
      (_, id) =>
        globalThis.browserCommand("parent", {
          method: "evaluate",
          tabId: id,
          expression: "location.hash",
        }),
      tabId,
    );
    assert.equal(evaluation.ok, true, JSON.stringify(evaluation));
    assert.equal(evaluation.value, "#guest-admission");
    await page.waitForFunction(() => window.__sideRecovery.metrics().open);
    const address = page.getByTestId("browser-address-input");
    await page.waitForFunction(() =>
      document
        .querySelector('[data-testid="browser-address-input"]')
        ?.value.includes("#guest-admission"),
    );
    const committedAddress = await address.inputValue();
    // 设备模拟时 webview 逻辑宽度固定，拖动会逐帧重排的是外层画布。
    // 等首次展开动画结束后测量画布，并检查同一个 guest 始终存活。
    await page.waitForFunction(() => {
      const panel = document.querySelector("[data-workspace-side-pane-panel]");
      return panel?.getAnimations().length === 0 && panel.querySelector("webview")?.clientWidth > 0;
    });
    const divider = await page.locator("[data-workspace-side-pane-resize-handle]").boundingBox();
    assert.ok(divider);
    const guestGeometry = () =>
      page.locator("webview").evaluate((view) => ({
        id: view.getWebContentsId(),
        canvasWidth: view.closest("[data-responsive-browser-mode]").clientWidth,
      }));
    const before = await guestGeometry();
    const x = divider.x + divider.width / 2;
    const y = divider.y + divider.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      for (const distance of [48, 96]) {
        await page.mouse.move(x - distance, y, { steps: 4 });
        assert.deepEqual(await guestGeometry(), before);
      }
    } finally {
      await page.mouse.up();
    }
    await page.waitForFunction(
      (width) => document.querySelector("[data-responsive-browser-mode]")?.clientWidth > width,
      before.canvasWidth,
    );
    assert.equal((await guestGeometry()).id, firstGuest);
    assert.deepEqual(await nativeLifecycle(), [{ name: "native-attached", id: firstGuest }]);
    await checkBusyMove(electron, page, tabId, firstGuest);
    // 模拟同步读取到一半时旧 guest 已被销毁，不能用半份快照覆盖地址栏。
    await page.locator("webview").evaluate((view) => {
      const originalURL = view.getURL;
      const originalTitle = view.getTitle;
      try {
        view.getURL = () => "about:blank";
        view.getTitle = () => {
          throw new Error("Invalid guestInstanceId: " + view.getWebContentsId());
        };
        for (const event of ["did-navigate", "dom-ready", "did-stop-loading"]) {
          view.dispatchEvent(new Event(event));
        }
      } finally {
        view.getURL = originalURL;
        view.getTitle = originalTitle;
      }
    });
    const activeTab = await page.evaluate(() => window.__sideRecovery.metrics().activeTab);
    await page.evaluate(() => window.__sideRecovery.collapse());
    await page.waitForFunction(() => !window.__sideRecovery.metrics().open);
    assert.equal(await address.inputValue(), committedAddress);
    const background = await electron.evaluate(() =>
      globalThis.browserCommand("background", { method: "newTab" }),
    );
    assert.equal(background.ok, true, JSON.stringify(background));
    await page.waitForFunction(() => document.querySelectorAll("webview").length === 2);
    assert.deepEqual(
      await page.evaluate(() => ({
        open: window.__sideRecovery.metrics().open,
        active: window.__sideRecovery.metrics().activeTab,
      })),
      { open: false, active: activeTab },
    );
    const hiddenEvaluation = await electron.evaluate(
      (_, id) =>
        globalThis.browserCommand("background", {
          method: "evaluate",
          tabId: id,
          expression: "40+2",
        }),
      background.tab.tabId,
    );
    assert.equal(hiddenEvaluation.value, 42, JSON.stringify(hiddenEvaluation));
    await electron.evaluate(() => {
      const event = globalThis.events.findLast((e) => e.name === "Ready");
      globalThis.owner.webContents.send("Ready", { ...event.owner, tabId: event.tabId });
    });
    await page.waitForFunction(() => window.__sideRecovery.metrics().tabs.length === 2);
    assert.equal(await page.locator("webview").count(), 2);
    const guestIds = await page
      .locator("webview")
      .evaluateAll((views) => views.map((view) => view.getWebContentsId()));
    assert.ok(guestIds.includes(firstGuest));
    assert.deepEqual(await nativeLifecycle(), [
      { name: "native-attached", id: firstGuest },
      { name: "native-attached", id: guestIds.find((id) => id !== firstGuest) },
    ]);
    await checkWindowRoundTrip(electron, page, tabId, firstGuest, errors);
    assert.deepEqual(errors, []);
  },
);
