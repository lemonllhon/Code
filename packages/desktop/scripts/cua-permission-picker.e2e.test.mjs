import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { desktopRoot, loadSource } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const rendererDir = resolve(desktopRoot, "src/renderer");

test("在系统设置中退出应用会取消每个窗口的引导，真正的打开失败仍返回错误", async (t) => {
  const { registerCuaPermissionIpcHandlers, testElectron } = await loadSource(
    t,
    "src/main/ipc/desktopCuaPermissionIpc.ts",
    {
      electron: `
        import { EventEmitter } from 'node:events';
        export const app = new EventEmitter(), handlers = new Map(), panelShown = Promise.withResolvers();
        export const ipcMain = {handle: (name, handler) => handlers.set(name, handler), on() {}};
        export const shell = {openExternal: async () => {}};
        export const nativeImage = {}, clipboard = {};
      `,
      "node:child_process": `export function execFile(_file, _args, _options, callback) { callback(null, {stdout: ""}); }`,
      "../windows/cuaPermissionDragPanel.js": `
        import {panelShown} from 'electron';
        export const createDragPanelForSession = () => ({show: panelShown.resolve, hide() {}, destroy() {}});
      `,
      "./desktopCuaHelperInstaller.js": `
        export const createDesktopCuaHelperInstaller = () => ({
          ensureInstalled: async () => '/fixture/Helper.app',
          verifyInstalled: async () => {}
        });
      `,
      "@lcode/services/cua-permission-broker": `
        export const resolveHelperPermissionSubjectIdentity = async (appPath) =>
          ({appPath, bundleId: 'fixture', displayName: 'Helper', executablePath: appPath + '/Contents/MacOS/helper'});
      `,
    },
    {
      define: { "process.platform": '"darwin"', "process.getSystemVersion": "fixtureMacOSVersion" },
      banner: { js: "const fixtureMacOSVersion = () => '27.3';" },
    },
  );
  registerCuaPermissionIpcHandlers({
    logger: { info() {}, warn() {} },
    currentApplicationLocale: () => "zh-CN",
  });
  const open = testElectron.handlers.get("lcode:open-cua-permission-onboarding");
  const participants = [1, 2].map((id) =>
    open({ sender: { id } }, { operationId: "settings", requiredPermissions: ["accessibility"] }),
  );
  await testElectron.panelShown.promise;
  testElectron.app.emit("before-quit", { defaultPrevented: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(testElectron.app.listenerCount("browser-window-focus"), 1);
  testElectron.app.emit("before-quit", { defaultPrevented: false });
  for (const result of await Promise.all(participants)) {
    assert.equal(result.success, false);
    assert.equal(result.canceled, true);
    assert.equal(result.returnedFromSettings, false);
    assert.equal(result.restartHelperAfterReturn, undefined);
  }
  assert.equal(testElectron.app.listenerCount("browser-window-focus"), 0);
  assert.equal(testElectron.app.listenerCount("before-quit"), 0);

  testElectron.shell.openExternal = async () => {
    throw new Error("System Settings unavailable");
  };
  const failure = await open({ sender: { id: 1 } }, { operationId: "settings" });
  assert.equal(failure.success, false);
  assert.equal(failure.canceled, undefined);
  assert.match(failure.error, /System Settings unavailable/u);
  assert.equal(testElectron.app.listenerCount("before-quit"), 0);
});

test("系统版本与权限阶段决定使用选择器还是拖拽", async (t) => {
  const { cuaPermissionPanelMode } = await loadSource(t, "src/main/ipc/cuaOsSupport.ts");
  for (const [version, permission, mode] of [
    ["15.2", "accessibility", "drag"],
    ["27.2.1", "accessibility", "drag"],
    ["27.3", "accessibility", "app-picker"],
    ["27.3.1", "accessibility", "app-picker"],
    ["28.0", "accessibility", "app-picker"],
    ["27.3.1", "screen_recording", "drag"],
  ]) {
    assert.equal(cuaPermissionPanelMode(version, permission), mode, `${version} ${permission}`);
  }
});

test("只有当前可见的选择器浮窗可以请求复制", async (t) => {
  const { createCuaPermissionDragPanel } = await loadSource(
    t,
    "src/main/windows/cuaPermissionDragPanel.ts",
  );
  let ready;
  let visible = false;
  const states = [];
  const panel = createCuaPermissionDragPanel({
    createWindow: () => ({
      onceReadyToShow: (callback) => (ready = callback),
      setBounds: () => {},
      showInactive: () => (visible = true),
      hide: () => (visible = false),
      destroy: () => (visible = false),
      isDestroyed: () => false,
      isVisibleForSender: (senderId) => visible && senderId === 42,
      send: (_channel, state) => states.push(state.mode),
    }),
    getDisplayWorkArea: () => ({ x: 0, y: 0, width: 1280, height: 800 }),
    getLocale: () => "zh-CN",
    logger: { info() {}, warn() {} },
  });
  t.after(() => panel.destroy());
  panel.show("accessibility", "app-picker");
  assert.equal(panel.isAppPickerFor(42), false);
  ready();
  assert.equal(panel.isAppPickerFor(42), true);
  assert.equal(panel.isAppPickerFor(43), false);
  panel.hideForSender(43);
  assert.equal(visible, true);
  panel.hideForSender(42);
  assert.equal(visible, false);
  assert.equal(panel.isAppPickerFor(42), false);
  panel.show("screen_recording", "drag");
  assert.equal(panel.isAppPickerFor(42), false);
  assert.equal(visible, true);
  panel.hideForSender(42);
  assert.equal(visible, false);
  assert.deepEqual(states, ["app-picker", "drag"]);
});

test("选择器浮窗等待 Helper 准备后提供复制按钮，切换到录屏后可拖拽", async (t) => {
  const html = await readFile(resolve(rendererDir, "cua-permission-panel.html"), "utf8");
  const { outputFiles } = await build({
    entryPoints: [resolve(rendererDir, "src/entries/cua-permission-panel.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    jsx: "automatic",
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(html.replace(/<script type="module"[^>]*><\/script>/u, ""));
  await page.evaluate(() => {
    window.calls = [];
    window.cuaPermissionPanel = {
      prepareDrag: () => new Promise((resolve) => (window.finishPrepare = resolve)),
      copyHelperPath: async () => {
        window.calls.push("copy");
        return window.calls.filter((call) => call === "copy").length > 1;
      },
      startDrag: () => window.calls.push("drag"),
      notifyDragEnded: () => window.calls.push("end"),
      dismiss: () => window.calls.push("dismiss"),
      onState: (callback) => (window.showPermission = callback),
    };
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.evaluate(() =>
    window.showPermission({
      permission: "accessibility",
      mode: "app-picker",
      locale: "en-US",
      iconDataUrl: null,
    }),
  );
  const tile = page.locator("#tile");
  const copyButton = page.locator("#copyHelperPath");
  assert.equal(await tile.getAttribute("draggable"), "false");
  assert.equal(await copyButton.isDisabled(), true);
  assert.match(await page.locator("#hint").innerText(), /System & App Protection Override/u);
  await tile.dispatchEvent("dragstart");
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await page.evaluate(() =>
    window.finishPrepare({
      success: true,
      helperDisplayName: "LCode Computer Use Dev",
      helperAppPath: "/test/LCode Computer Use Dev.app",
    }),
  );
  assert.equal(await tile.innerText(), "LCode Computer Use Dev");
  await copyButton.click();
  await page.getByRole("button", { name: "Try copying again" }).waitFor();
  await copyButton.click();
  await page.getByRole("button", { name: "Path copied" }).waitFor();
  await page.getByRole("button", { name: "Hide guide" }).click();

  await page.evaluate(() =>
    window.showPermission({
      permission: "screen_recording",
      mode: "drag",
      locale: "zh-CN",
      iconDataUrl: null,
    }),
  );
  assert.equal(await copyButton.isVisible(), false);
  assert.equal(await tile.getAttribute("draggable"), "true");
  await tile.dispatchEvent("dragstart");
  await tile.dispatchEvent("dragend");
  await page.getByRole("button", { name: "收起引导" }).click();
  assert.deepEqual(await page.evaluate(() => window.calls), [
    "copy",
    "copy",
    "dismiss",
    "drag",
    "end",
    "dismiss",
  ]);
});
