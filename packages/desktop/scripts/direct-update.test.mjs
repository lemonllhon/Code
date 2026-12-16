import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { loadMacUpdateRuntime } from "./main-runtime-test-fixture.mjs";

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("实际更新器允许跨主版本直升，同版本和较新版本不降级", async () => {
  const { NsisUpdater } = createRequire(import.meta.url)("electron-updater");
  for (const [version, expected] of [
    ["1.0.0", true],
    ["3.18.6", true],
    ["3.22.9", true],
    ["8.12.3", false],
    ["9.0.0", false],
  ]) {
    const updater = new NsisUpdater(undefined, { version });
    assert.equal(await updater.isUpdateAvailable({ version: "8.12.3" }), expected, version);
  }
});

async function loadRuntime(t, options = {}) {
  let poll;
  t.mock.method(globalThis, "setInterval", (callback) => {
    poll = callback;
    return { unref() {} };
  });
  const runtime = await loadMacUpdateRuntime(t, {
    electron: `
      import {EventEmitter} from 'node:events';
      export const events=[], controls={version:'3.19.0',checks:0,downloads:[]};
      export const win={isDestroyed:()=>false,webContents:{id:1,send:(channel,payload)=>events.push({channel,payload})}};
      export const updater=Object.assign(new EventEmitter(),{
        setFeedURL(options){controls.feed=options},
        async checkForUpdates(){
          controls.checks++; this.emit('checking-for-update');
          const version=controls.versions?.shift()??controls.version;
          const channel=controls.channel??await controls.feed.resolveReleaseChannel();
          await controls.barrier;
          if(controls.failure){if(controls.emitError)this.emit('error',controls.failure);throw controls.failure;}
          this.emit(controls.unavailable?'update-not-available':'update-available',{
            version,releaseNotes:'Notes '+version,lcodeReleaseChannel:channel
          });
          await controls.requestCompletion;
        }
      });
      export const handlers=new Map();
      export const ipcMain={handle:(name,handler)=>handlers.set(name,handler),on(){}};
      export const BrowserWindow={getAllWindows:()=>[win],getFocusedWindow:()=>win};
      export const Menu={getApplicationMenu:()=>null},net={};
      export const app={isPackaged:true,getVersion:()=> '3.18.6',getPath:()=> '/fixture'};
    `,
    "./verifiedUpdateArtifact.js": `
      import {controls} from 'electron';
      export const selectVerifiedUpdateArtifact=info=>{if(controls.invalidArtifact)throw Error('invalid artifact');return {url:'https://fixture.invalid/'+info.version+'.dmg',fileName:info.version+'.dmg',size:3,sha512:'fixture'}};
      export const downloadVerifiedUpdateArtifact=async({artifact})=>{controls.downloads.push(artifact);await controls.downloadBarrier;return '/fixture/verified-LCode.dmg'};
    `,
  });
  t.after(() => runtime.initAutoUpdater({ enabled: false }));
  if (options.configure) options.configure(runtime.testElectron.controls);
  await runtime.initAutoUpdater(options);
  await flush();
  return { ...runtime, poll: () => poll() };
}

test("已有中间版本提示时，手动检查重新读取清单并直接发现最新版", async (t) => {
  const runtime = await loadRuntime(t);
  const { controls, win } = runtime.testElectron;
  assert.equal(runtime.getAutoUpdaterState().version, "3.19.0");
  controls.version = "4.7.0";
  runtime.checkForUpdateMenuClick(win);
  await flush();
  assert.equal(controls.checks, 2);
  assert.equal(runtime.getAutoUpdaterState().version, "4.7.0");
  assert.equal(runtime.testElectron.updater.disableDifferentialDownload, true);
});

test("已有更新提示继续轮询，checking 和 downloading 保持互斥", async (t) => {
  const runtime = await loadRuntime(t);
  const { controls, updater, handlers, win } = runtime.testElectron;
  controls.version = "4.7.0";
  let release;
  controls.barrier = new Promise((resolve) => (release = resolve));
  runtime.poll();
  assert.equal(controls.checks, 2);
  runtime.poll();
  assert.equal(controls.checks, 2);
  release();
  await flush();
  assert.equal(runtime.getAutoUpdaterState().version, "4.7.0");
  let releaseDownload;
  controls.downloadBarrier = new Promise((resolve) => (releaseDownload = resolve));
  handlers.get("lcode:download-update")();
  await flush();
  assert.equal(runtime.getAutoUpdaterState().kind, "update-available");
  runtime.poll();
  runtime.checkForUpdateMenuClick(win);
  assert.equal(controls.checks, 3);
  updater.emit("download-progress", { percent: 10 });
  runtime.poll();
  assert.equal(controls.checks, 3);
  releaseDownload();
  await flush();
});

test("preview ready 保留完整 SemVer 顺序，后续 preview 与正式版可直接替代", async (t) => {
  const runtime = await loadRuntime(t);
  const { updater, handlers, controls } = runtime.testElectron;
  for (const version of ["4.0.0-preview.1", "4.0.0-preview.9", "4.0.0"]) {
    controls.version = version;
    updater.emit("update-available", { version });
    await flush();
    assert.equal(runtime.getAutoUpdaterState().kind, "update-available");
    assert.equal(runtime.getAutoUpdaterState().version, version);
    handlers.get("lcode:download-update")();
    await flush();
    assert.equal(runtime.getAutoUpdaterState().kind, "update-downloaded");
    assert.equal(runtime.getAutoUpdaterState().version, version);
  }
  for (const version of ["4.0.0", "4.0.0-preview.9", "3.99.0"]) {
    updater.emit("update-available", { version });
    await flush();
    assert.equal(runtime.getAutoUpdaterState().kind, "update-downloaded");
    assert.equal(runtime.getAutoUpdaterState().version, "4.0.0");
  }
});

test("点击下载先核实清单，连点只核实一次并下载最新目标及说明", async (t) => {
  const runtime = await loadRuntime(t);
  const { controls, handlers } = runtime.testElectron;
  controls.version = "3.25.2";
  let release;
  controls.barrier = new Promise((resolve) => (release = resolve));
  handlers.get("lcode:download-update")();
  handlers.get("lcode:download-update")();
  await flush();
  assert.equal(controls.checks, 2);
  assert.deepEqual(controls.downloads, []);
  assert.equal(runtime.getAutoUpdaterState().enabled, false);
  release();
  await flush();
  assert.deepEqual(
    controls.downloads.map((artifact) => artifact.fileName),
    ["3.25.2.dmg"],
  );
  assert.equal(runtime.getAutoUpdaterState().version, "3.25.2");
  assert.equal(runtime.getAutoUpdaterState().releaseNotes.markdown, "Notes 3.25.2");
});

test("自动下载等待发现请求完成，再独立核实一次，不递归检查", async (t) => {
  let release;
  const runtime = await loadRuntime(t, {
    configure(controls) {
      controls.versions = ["3.25.1", "3.25.2"];
      controls.requestCompletion = new Promise((resolve) => (release = resolve));
    },
    settingService: { get: async () => ({ autoDownloadAndInstallUpdates: true }) },
  });
  const { controls } = runtime.testElectron;
  assert.equal(controls.checks, 1);
  assert.deepEqual(controls.downloads, []);
  release();
  await flush();
  assert.equal(controls.checks, 2);
  assert.deepEqual(
    controls.downloads.map((artifact) => artifact.fileName),
    ["3.25.2.dmg"],
  );
  assert.equal(runtime.getAutoUpdaterState().kind, "update-downloaded");
});

test("核实期间关闭自动下载偏好后停止，不循环核实且恢复入口", async (t) => {
  const settings = { autoDownloadAndInstallUpdates: true };
  let release;
  const runtime = await loadRuntime(t, {
    configure(controls) {
      controls.requestCompletion = new Promise((resolve) => (release = resolve));
    },
    settingService: { get: async () => settings },
  });
  settings.autoDownloadAndInstallUpdates = false;
  release();
  await flush();
  assert.equal(runtime.testElectron.controls.checks, 2);
  assert.deepEqual(runtime.testElectron.controls.downloads, []);
  assert.equal(runtime.getAutoUpdaterState().enabled, true);
  assert.equal(runtime.getAutoUpdaterState().kind, "update-available");
});

for (const failure of ["network", "artifact", "event-and-promise"])
  test(`下载前核实 ${failure} 失败不下载缓存目标，重试重新核实`, async (t) => {
    const runtime = await loadRuntime(t);
    const { controls, handlers } = runtime.testElectron;
    if (failure === "artifact") controls.invalidArtifact = true;
    else controls.failure = new Error("manifest unavailable");
    controls.emitError = failure === "event-and-promise";
    handlers.get("lcode:download-update")({ sender: { id: 1 } });
    await flush();
    assert.deepEqual(controls.downloads, []);
    assert.equal(runtime.getAutoUpdaterState().kind, "update-available");
    assert.equal(runtime.getAutoUpdaterState().enabled, true);
    assert.ok(runtime.testElectron.events.some(({ payload }) => payload.kind === "error"));
    controls.failure = null;
    controls.invalidArtifact = false;
    controls.version = "3.25.2";
    handlers.get("lcode:download-update")();
    await flush();
    assert.equal(controls.checks, 3);
    assert.equal(runtime.getAutoUpdaterState().version, "3.25.2");
  });

for (const outcome of ["unavailable", "skipped", "channel-change"]) {
  test(`下载前核实遇到 ${outcome}，不得下载旧目标`, async (t) => {
    const settings = { receivePreviewUpdates: false };
    const runtime = await loadRuntime(t, { settingService: { get: async () => settings } });
    const { controls, handlers } = runtime.testElectron;
    controls.version = "3.25.2";
    controls.unavailable = outcome === "unavailable";
    if (outcome === "skipped") settings.skippedElectronUpdateVersions = { stable: "3.25.2" };
    let release;
    controls.barrier = new Promise((resolve) => (release = resolve));
    handlers.get("lcode:download-update")();
    await flush();
    if (outcome === "channel-change") {
      settings.receivePreviewUpdates = true;
      controls.version = "4.0.0-preview.1";
      runtime.refreshAutoUpdaterReleaseChannel(true);
    }
    release();
    await flush();
    if (outcome === "channel-change") {
      assert.equal(controls.checks, 4);
      assert.deepEqual(
        controls.downloads.map((artifact) => artifact.fileName),
        ["4.0.0-preview.1.dmg"],
      );
      assert.equal(runtime.getAutoUpdaterState().channel, "preview");
    } else {
      assert.deepEqual(controls.downloads, []);
      assert.equal(runtime.getAutoUpdaterState().kind, "idle");
    }
  });
}

test("跨 preview 升级后丢弃旧说明，尚未安装的新 preview 仍可恢复", async (t) => {
  const runtime = await loadRuntime(t);
  const updates = [];
  const settings = {};
  const service = {
    get: async () => settings,
    update: async (patch) => {
      updates.push(patch);
      Object.assign(settings, patch);
    },
  };
  runtime.testElectron.app.getVersion = () => "4.0.0-preview.9";
  settings.pendingPostUpdateReleaseNotes = { version: "4.0.0-preview.1", markdown: "fixture" };
  await runtime.hydratePendingPostUpdateReleaseNotes(service);
  assert.deepEqual(updates, [{ pendingPostUpdateReleaseNotes: undefined }]);
  runtime.testElectron.app.getVersion = () => "4.0.0-preview.1";
  settings.pendingPostUpdateReleaseNotes = { version: "4.0.0-preview.9", markdown: "fixture" };
  await runtime.hydratePendingPostUpdateReleaseNotes(service);
  assert.equal(runtime.getAutoUpdaterState().kind, "update-downloaded");
  assert.equal(runtime.getAutoUpdaterState().version, "4.0.0-preview.9");
});

test("从 pending 说明恢复的待安装状态点击安装时，未开启自动下载也通过受控二次核实恢复真实安装包", async (t) => {
  const runtime = await loadRuntime(t);
  const { controls, handlers } = runtime.testElectron;
  controls.version = "4.0.0";
  await runtime.hydratePendingPostUpdateReleaseNotes({
    get: async () => ({
      autoDownloadAndInstallUpdates: false,
      pendingPostUpdateReleaseNotes: { version: "4.0.0", markdown: "Notes 4.0.0" },
    }),
    update: async () => {},
  });
  assert.equal(runtime.getAutoUpdaterState().kind, "update-downloaded");
  const checksBeforeClick = controls.checks;
  await handlers.get("lcode:quit-and-install-update")();
  await flush();
  assert.equal(controls.checks, checksBeforeClick + 1, "点击安装必须走受控下载前清单核实");
  assert.deepEqual(
    controls.downloads.map((artifact) => artifact.fileName),
    ["4.0.0.dmg"],
  );
  assert.equal(runtime.getAutoUpdaterState().kind, "update-downloaded");
  assert.equal(runtime.getAutoUpdaterState().version, "4.0.0");
});

test("updater 初始化在首次检查前等待缓存清理，清理失败仅记录 warn 并继续检查", async (t) => {
  const order = [];
  const warnings = [];
  let releaseCleanup;
  const cleanupGate = new Promise((resolve) => (releaseCleanup = resolve));
  const runtime = await loadMacUpdateRuntime(t, {
    "../telemetry/logger.js": `export const logger={info(){},debug(){},error(){},warn:(...args)=>globalThis.__cleanupWarnings.push(args)};`,
    "./updateCacheCleanup.js": `
      export async function cleanupStartupUpdateCaches(options){
        globalThis.__cleanupOrder.push('cleanup-start');
        await globalThis.__cleanupGate;
        options.onError?.('electron-updater', new Error('cleanup failed'));
        globalThis.__cleanupOrder.push('cleanup-end');
      }
    `,
    electron: `
      import {EventEmitter} from 'node:events';
      export const events=[], controls={checks:0};
      export const updater=Object.assign(new EventEmitter(),{
        setFeedURL(){},
        async checkForUpdates(){
          globalThis.__cleanupOrder.push('check-start');
          controls.checks++;
          this.emit('update-not-available',{version:'3.18.6'});
        }
      });
      export const handlers=new Map();
      export const ipcMain={handle:(name,handler)=>handlers.set(name,handler),on(){}};
      export const BrowserWindow={getAllWindows:()=>[]};
      export const Menu={getApplicationMenu:()=>null},net={};
      export const app={isPackaged:true,getVersion:()=> '3.18.6',getPath:()=> '/fixture'};
    `,
  });
  globalThis.__cleanupOrder = order;
  globalThis.__cleanupWarnings = warnings;
  globalThis.__cleanupGate = cleanupGate;
  t.after(() => {
    delete globalThis.__cleanupOrder;
    delete globalThis.__cleanupWarnings;
    delete globalThis.__cleanupGate;
    return runtime.initAutoUpdater({ enabled: false });
  });
  const initPromise = runtime.initAutoUpdater({});
  await flush();
  assert.deepEqual(order, ["cleanup-start"]);
  assert.equal(runtime.testElectron.controls.checks, 0);
  releaseCleanup();
  await initPromise;
  await flush();
  assert.deepEqual(order, ["cleanup-start", "cleanup-end", "check-start"]);
  assert.equal(runtime.testElectron.controls.checks, 1);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0][0]), /electron-updater cache cleanup failed/u);
});
