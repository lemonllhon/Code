import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { _electron } from "playwright-core";
import { createServer } from "vite";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const mainSource = resolve(desktopRoot, "src/main/windows/resourceManagerWindow.ts");
const preloadSource = resolve(desktopRoot, "src/preload/resourceManager.ts");
const sharedSource = resolve(desktopRoot, "../shared/src/index.ts");

async function startResourceWindow(
  t,
  { locale = "zh-CN", preference = "system", holdLocale = false, failLocale = false } = {},
) {
  await mkdir(join(desktopRoot, "node_modules/.cache"), { recursive: true });
  const directory = await mkdtemp(join(desktopRoot, "node_modules/.cache/resource-locale-"));
  let electron;
  let server;
  t.after(async () => {
    await electron?.close();
    await server?.close();
    await cleanupFixtureDirectory(directory);
  });
  server = await createServer({
    configFile: resolve(desktopRoot, "vite.config.ts"),
    root: resolve(desktopRoot, "src/renderer"),
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    logLevel: "error",
  });
  await server.listen();
  t.diagnostic("Resource locale fixture: Vite ready");
  const rendererUrl = `http://127.0.0.1:${server.httpServer.address().port}`;
  const sharedPlugin = {
    name: "resource-locale-test-ports",
    setup(builder) {
      builder.onResolve({ filter: /^@lcode\/shared$/ }, () => ({ path: sharedSource }));
      builder.onResolve({ filter: /(?:^|\/)logger\.js$/ }, () => ({
        path: "logger",
        namespace: "fixture",
      }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        contents: "export const logger={info(){},warn(){},debug(){},error(){}};",
        loader: "js",
      }));
    },
  };
  const common = {
    bundle: true,
    platform: "node",
    external: ["electron"],
    plugins: [sharedPlugin],
    logLevel: "silent",
  };
  await build({
    ...common,
    stdin: {
      contents: `import ${JSON.stringify(preloadSource)}; localStorage.setItem('lcode-locale-preference',${JSON.stringify(preference)}); localStorage.setItem('lcode-theme','zai-dark');`,
      resolveDir: desktopRoot,
    },
    outfile: join(directory, "preload/resourceManager.cjs"),
    format: "cjs",
  });
  const mainEntry = join(directory, "entry.ts");
  await writeFile(
    mainEntry,
    `
    import {app,BrowserWindow,ipcMain} from 'electron';
    import {PlatformChannels} from ${JSON.stringify(sharedSource)};
    import * as resource from ${JSON.stringify(mainSource)};
    app.setPath('userData',${JSON.stringify(join(directory, "profile"))});
    app.commandLine.appendSwitch('lang','en-US');
    process.env.ELECTRON_RENDERER_URL=${JSON.stringify(rendererUrl)};
    let locale=${JSON.stringify(locale)};
    let held=${holdLocale},failed=${failLocale};
    const pending=[];
    const state={localeReads:0,scanStarts:0,scanCancels:0};
    let ready;
    const whenReady=new Promise(resolve=>{ready=resolve;});
    globalThis.localeFixture={
      state,whenReady,
      change(next){
        locale=next;
        resource.updateResourceManagerLocale(next);
        for(const win of BrowserWindow.getAllWindows())win.webContents.send(PlatformChannels.ApplicationLocaleChanged,next);
      },
      notify(next){for(const win of BrowserWindow.getAllWindows())win.webContents.send(PlatformChannels.ApplicationLocaleChanged,next);},
      release(){held=false;for(const entry of pending.splice(0))entry.resolve(entry.locale);},
      reopen(){resource.openResourceManager(locale);},
      close(){BrowserWindow.fromId(resource.getResourceManagerWindowId()).close();},
    };
    void app.whenReady().then(async()=>{
    process.stderr.write('locale-fixture app ready\\n');
    ipcMain.handle(PlatformChannels.GetApplicationLocale,()=>{
      state.localeReads++;
      if(failed)throw Error('fixture locale read failed');
      if(held)return new Promise(resolve=>pending.push({resolve,locale}));
      return locale;
    });
    ipcMain.handle(PlatformChannels.GetResourceUsageSnapshot,()=>({sampledAt:Date.now(),logicalCpuCount:4,processes:[],app:{cpuPercent:0,memoryBytes:0},system:{cpuPercent:0,memoryTotalBytes:1,memoryUsedBytes:0}}));
    ipcMain.on(PlatformChannels.SetResourceUsageSamplingActive,()=>{});
    ipcMain.handle(PlatformChannels.StorageGetSnapshot,()=>null);
    ipcMain.handle(PlatformChannels.StorageStartScan,()=>({jobId:'locale-fixture-'+(++state.scanStarts)}));
    ipcMain.handle(PlatformChannels.StorageCancelScan,()=>{state.scanCancels++;});
    resource.openResourceManager(locale);
    ready();
    });
  `,
  );
  await build({
    ...common,
    entryPoints: [mainEntry],
    outfile: join(directory, "main/index.mjs"),
    format: "esm",
  });
  t.diagnostic("Resource locale fixture: main and preload built");
  electron = await _electron.launch({
    args: [join(directory, "main/index.mjs")],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_TEST_CONTEXT: undefined },
  });
  t.diagnostic("Resource locale fixture: Electron launched");
  await electron.evaluate(async () => globalThis.localeFixture.whenReady);
  t.diagnostic("Resource locale fixture: resource window created");
  const page = await electron.firstWindow();
  await page.waitForURL("**/resource-manager.html");
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const localeRead = () => electron.evaluate(() => globalThis.localeFixture.state.localeReads);
  const nativeTitle = () =>
    electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((win) => win.webContents.getURL().includes("resource-manager.html"))
        ?.getTitle(),
    );
  const change = (locale) =>
    electron.evaluate((_electron, locale) => globalThis.localeFixture.change(locale), locale);
  t.after(() => assert.deepEqual(errors, []));
  return { electron, page, localeRead, nativeTitle, change };
}

async function assertLocale(page, nativeTitle, locale) {
  const chinese = locale === "zh-CN";
  const title = chinese ? "资源管理器" : "Resource manager";
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  await page.waitForFunction((expected) => document.title === expected, title);
  assert.equal(await nativeTitle(), title);
  assert.equal(await page.locator("html").getAttribute("lang"), locale);
  assert.equal(
    await page.getByRole("tab", { name: chinese ? "内存" : "Memory", exact: true }).count(),
    1,
  );
  assert.equal(
    await page.getByRole("tab", { name: chinese ? "存储" : "Storage", exact: true }).count(),
    1,
  );
}

test(
  "resource window follows resolved application language with English navigator and preserves its storage job",
  { timeout: 120_000 },
  async (t) => {
    const { electron, page, nativeTitle, change } = await startResourceWindow(t);
    await assertLocale(page, nativeTitle, "zh-CN");
    assert.match(await page.evaluate(() => navigator.language), /^en/i);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("lcode-locale-preference")),
      "system",
    );
    await page.getByRole("tab", { name: "存储", exact: true }).click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="resource-manager-tab-storage"]')
          ?.getAttribute("data-state") === "active",
    );
    await change("en-US");
    await assertLocale(page, nativeTitle, "en-US");
    assert.equal(
      await page.getByRole("tab", { name: "Storage", exact: true }).getAttribute("data-state"),
      "active",
    );
    await change("zh-CN");
    await assertLocale(page, nativeTitle, "zh-CN");
    assert.equal(
      await page.getByRole("tab", { name: "存储", exact: true }).getAttribute("data-state"),
      "active",
    );
    assert.deepEqual(
      await electron.evaluate(() => ({
        starts: globalThis.localeFixture.state.scanStarts,
        cancels: globalThis.localeFixture.state.scanCancels,
      })),
      { starts: 1, cancels: 0 },
    );
    await electron.evaluate(() => globalThis.localeFixture.notify("invalid-locale"));
    assert.equal(await page.getByRole("heading", { name: "资源管理器", exact: true }).count(), 1);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("lcode-locale-preference")),
      "system",
    );
    const closed = page.waitForEvent("close");
    await electron.evaluate(() => globalThis.localeFixture.close());
    await closed;
    const reopened = electron.waitForEvent("window");
    await electron.evaluate(() => globalThis.localeFixture.reopen());
    const nextPage = await reopened;
    await assertLocale(nextPage, nativeTitle, "zh-CN");
  },
);

test(
  "an explicit application locale overrides stale local preference and invalid notifications are ignored",
  { timeout: 120_000 },
  async (t) => {
    const { electron, page, nativeTitle } = await startResourceWindow(t, {
      locale: "en-US",
      preference: "zh-CN",
    });
    await assertLocale(page, nativeTitle, "en-US");
    await electron.evaluate(() => globalThis.localeFixture.notify(null));
    await electron.evaluate(() => globalThis.localeFixture.notify("zh-TW"));
    assert.equal(
      await page.getByRole("heading", { name: "Resource manager", exact: true }).count(),
      1,
    );
    assert.equal(
      await page.evaluate(() => localStorage.getItem("lcode-locale-preference")),
      "zh-CN",
    );
  },
);

test(
  "locale events win over a delayed initial read without an incorrect language frame",
  { timeout: 120_000 },
  async (t) => {
    const { electron, page, nativeTitle, change } = await startResourceWindow(t, {
      locale: "en-US",
      holdLocale: true,
    });
    await page.waitForFunction(() => !!window.resourceManager);
    await electron.evaluate(async () => {
      while (globalThis.localeFixture.state.localeReads === 0)
        await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(await page.getByTestId("resource-manager").count(), 0);
    await change("zh-CN");
    await assertLocale(page, nativeTitle, "zh-CN");
    await electron.evaluate(() => globalThis.localeFixture.release());
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await assertLocale(page, nativeTitle, "zh-CN");
  },
);

test(
  "a failed initial language read falls back and can recover from a later locale event",
  { timeout: 120_000 },
  async (t) => {
    const { page, nativeTitle, change } = await startResourceWindow(t, {
      locale: "zh-CN",
      preference: "zh-CN",
      failLocale: true,
    });
    await assertLocale(page, nativeTitle, "zh-CN");
    await change("en-US");
    await assertLocale(page, nativeTitle, "en-US");
  },
);
