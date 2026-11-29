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

test("系统版本与权限阶段决定使用选择器还是拖拽", async (t) => {
  const { cuaPermissionPanelMode } = await loadSource(t, "src/main/cuaOsSupport.ts");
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
    "src/main/cuaPermissionDragPanel.ts",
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
  panel.hide();
  assert.equal(panel.isAppPickerFor(42), false);
  panel.show("screen_recording", "drag");
  assert.equal(panel.isAppPickerFor(42), false);
  assert.deepEqual(states, ["app-picker", "drag"]);
});

test("选择器浮窗等待 Helper 准备后提供复制按钮，切换到录屏后可拖拽", async (t) => {
  const html = await readFile(resolve(rendererDir, "cua-permission-panel.html"), "utf8");
  const { outputFiles } = await build({
    entryPoints: [resolve(rendererDir, "cuaPermissionPanel.ts")],
    bundle: true,
    write: false,
    platform: "browser",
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
  assert.deepEqual(await page.evaluate(() => window.calls), ["copy", "copy", "drag", "end"]);
});
