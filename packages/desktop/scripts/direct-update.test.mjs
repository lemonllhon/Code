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

async function loadRuntime(t) {
  let poll;
  t.mock.method(globalThis, "setInterval", (callback) => {
    poll = callback;
    return { unref() {} };
  });
  const runtime = await loadMacUpdateRuntime(t, {
    electron: `
      import {EventEmitter} from 'node:events';
      export const events=[], controls={version:'3.19.0',checks:0};
      export const win={isDestroyed:()=>false,webContents:{id:1,send:(channel,payload)=>events.push({channel,payload})}};
      export const updater=Object.assign(new EventEmitter(),{
        setFeedURL(options){controls.feed=options},
        async checkForUpdates(){
          controls.checks++; this.emit('checking-for-update');
          await controls.barrier;
          this.emit('update-available',{version:controls.version});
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
      export const selectVerifiedUpdateArtifact=()=>({url:'https://fixture.invalid/LCode.dmg',fileName:'LCode.dmg',size:3,sha512:'fixture'});
      export const downloadVerifiedUpdateArtifact=async()=>{await controls.downloadBarrier;return '/fixture/verified-LCode.dmg'};
    `,
  });
  t.after(() => runtime.initAutoUpdater({ enabled: false }));
  await runtime.initAutoUpdater({});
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
  assert.equal(runtime.getAutoUpdaterState().kind, "update-available");
  runtime.poll();
  runtime.checkForUpdateMenuClick(win);
  assert.equal(controls.checks, 2);
  updater.emit("download-progress", { percent: 10 });
  runtime.poll();
  assert.equal(controls.checks, 2);
  releaseDownload();
  await flush();
});

test("preview ready 保留完整 SemVer 顺序，后续 preview 与正式版可直接替代", async (t) => {
  const runtime = await loadRuntime(t);
  const { updater, handlers } = runtime.testElectron;
  for (const version of ["4.0.0-preview.1", "4.0.0-preview.9", "4.0.0"]) {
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
