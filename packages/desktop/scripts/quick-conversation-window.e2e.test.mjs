import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { _electron } from "playwright-core";
import { startWorkflowProgressBrowser } from "../../web/test/workflow-execution-progress-browser.mjs";
import { assertNativeQuickComposerBottom } from "../../web/test/quick-conversation-layout-cases.mjs";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");

async function assertControlDenied(page, id) {
  const denied = await page.evaluate(
    (token) =>
      window.lcode.controlQuickConversationWindow({ id: token, action: "show" }).then(
        () => false,
        () => true,
      ),
    id,
  );
  assert.equal(denied, true);
}

test("原生悬浮快捷对话复用 Composer、原生文件与任务状态", { timeout: 180_000 }, async (t) => {
  const { port } = await startWorkflowProgressBrowser(t);
  const cache = join(desktopRoot, "node_modules/.cache");
  await mkdir(cache, { recursive: true });
  const directory = await mkdtemp(join(cache, "quick-conversation-"));
  let electron;
  t.after(async () => {
    await electron
      ?.evaluate(({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) win.destroy();
      })
      .catch(() => {});
    await electron?.close().catch(() => {});
    await cleanupFixtureDirectory(directory);
  });
  const source = (file) => JSON.stringify(resolve(desktopRoot, file).replaceAll("\\", "/"));
  const aliases = {
    name: "workspace-entries",
    setup(builder) {
      builder.onResolve({ filter: /^@lcode\/(shared|model-option-map)$/ }, (args) => ({
        path: resolve(
          desktopRoot,
          args.path === "@lcode/shared"
            ? "../shared/src/index.ts"
            : "../model-option-map/src/index.ts",
        ),
      }));
    },
  };
  await build({
    stdin: { contents: `import ${source("src/preload/index.ts")};`, resolveDir: desktopRoot },
    outfile: join(directory, "preload.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    plugins: [aliases],
    logLevel: "silent",
  });
  await build({
    stdin: {
      contents: `
    import {app,BrowserWindow,globalShortcut} from 'electron';
    import {configureDesktopToolWindows} from ${source("src/main/desktopToolWindows.ts")};
    import {configureQuickConversationShortcuts,requestQuickConversation,isQuickConversationWindow} from ${source("src/main/desktopQuickConversationWindows.ts")};
    app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.disableHardwareAcceleration();
    app.whenReady().then(async()=>{
      configureQuickConversationShortcuts(undefined,false);
      const win=new BrowserWindow({show:false,width:1100,height:800,webPreferences:{preload:${JSON.stringify(join(directory, "preload.cjs"))},contextIsolation:true,nodeIntegration:false}});
      configureDesktopToolWindows(win,()=>{});globalThis.owner=win;globalThis.wake=requestQuickConversation;
      globalThis.configureKeys=configureQuickConversationShortcuts;
      globalThis.configureOwner=win=>configureDesktopToolWindows(win,()=>{});globalThis.isQuickWindow=isQuickConversationWindow;
      globalThis.fixturePreload=${JSON.stringify(join(directory, "preload.cjs"))};
      await win.loadURL('http://127.0.0.1:${port}/test/fixtures/conversation-send.html?quick&nativeQuick&existing&theme=zai-dark');
    });
    app.on('window-all-closed',()=>app.quit());
  `,
      resolveDir: desktopRoot,
    },
    outfile: join(directory, "main.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    external: ["electron"],
    plugins: [aliases],
    logLevel: "silent",
  });
  await writeFile(
    join(directory, "bootstrap.cjs"),
    `const{app}=require('electron');process.on('uncaughtException',e=>{console.error(e);app.exit(1)});process.on('unhandledRejection',e=>{console.error(e);app.exit(1)});import(${JSON.stringify(pathToFileURL(join(directory, "main.mjs")).href)}).catch(e=>{console.error(e);app.exit(1)});`,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  electron = await _electron.launch({
    executablePath: require("electron"),
    args: [join(directory, "bootstrap.cjs")],
    env,
  });
  const page = await electron.firstWindow();
  page.setDefaultTimeout(12_000);
  const errors = [];
  const watch = (target) =>
    target.on("pageerror", (e) => {
      errors.push(e.message);
      t.diagnostic(e.stack);
    });
  watch(page);
  const editor = page.getByTestId("v4-composer-input");
  await editor.fill("原窗口草稿");
  await editor.evaluate((node) => {
    globalThis.__nativeQuickEditor = node;
  });
  let popupEvent = electron.waitForEvent("window");
  await page.getByTestId("quick-conversation-open").click();
  const popup = await popupEvent;
  popup.setDefaultTimeout(12_000);
  watch(popup);
  await popup.getByTestId("quick-conversation-native").waitFor();
  await mkdir(join(desktopRoot, ".e2e-artifacts"), { recursive: true });
  await popup.screenshot({
    path: join(desktopRoot, ".e2e-artifacts/quick-conversation-native.png"),
  });
  const nativeEditor = popup.getByTestId("v4-composer-input");
  const nativeId = await popup.evaluate(() => window.name.slice("lcode-quick-".length));
  await assertNativeQuickComposerBottom(popup, electron, page);
  assert.equal(await nativeEditor.innerText(), "原窗口草稿");
  await page.evaluate(() => {
    document.documentElement.lang = "en-US";
  });
  await popup.waitForFunction(() => document.documentElement.lang === "en-US");
  await page.evaluate(() => {
    document.documentElement.lang = "zh-CN";
  });
  assert.equal(await page.getByTestId("v4-composer-input").count(), 0);
  await popup.getByTestId("chat-mode-select-trigger").click();
  const modeMenu = popup.locator('[data-slot="dropdown-menu-content"]');
  await modeMenu.waitFor();
  assert.equal(await page.locator('[data-slot="dropdown-menu-content"]').count(), 0);
  await popup.keyboard.press("Escape");
  await modeMenu.waitFor({ state: "hidden" });
  await nativeEditor.waitFor();
  await popup.waitForFunction(
    () => document.activeElement === document.querySelector('[data-testid="v4-composer-input"]'),
  );
  const thoughtTrigger = popup.getByTestId("chat-thought-level-select-trigger");
  const thoughtLabel = await thoughtTrigger.innerText();
  await nativeEditor.press("Control+t");
  await popup.waitForFunction(
    (previous) =>
      document.querySelector('[data-testid="chat-thought-level-select-trigger"]').innerText !==
      previous,
    thoughtLabel,
  );
  await nativeEditor.press("Control+m");
  await popup.locator('[data-slot="dropdown-menu-content"]').waitFor();
  await popup.keyboard.press("Escape");
  await popup.waitForFunction(
    () => document.activeElement === document.querySelector('[data-testid="v4-composer-input"]'),
  );
  assert.equal(
    await electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w !== globalThis.owner)
        .isAlwaysOnTop(),
    ),
    true,
  );
  assert.equal(
    await electron.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(globalThis.isQuickWindow).length,
    ),
    1,
  );
  await nativeEditor.fill("悬浮窗口发送");
  await nativeEditor.press("Enter");
  await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
  assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls[0].text), "悬浮窗口发送");
  await popup.getByTestId("quick-task-waiting").getByText("需要输入", { exact: true }).waitFor();
  await page.evaluate(() => globalThis.__quickFixture.update("waiting", "running"));
  await popup.getByTestId("quick-task-waiting").getByText("运行中", { exact: true }).waitFor();
  await popup.getByTestId("quick-conversation-pin").click();
  await popup.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="quick-conversation-pin"]')
        .getAttribute("aria-pressed") === "false",
  );
  assert.equal(
    await electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w !== globalThis.owner)
        .isAlwaysOnTop(),
    ),
    false,
  );
  await electron.evaluate(() => {
    globalThis.owner.show();
    globalThis.owner.focus();
  });
  await page.waitForFunction(() => document.hasFocus());
  await electron.evaluate(() => globalThis.wake());
  await popup.waitForFunction(() => document.hasFocus());
  if (process.platform === "win32") {
    const { mouse, Point, Button: MouseButton, straightTo } = require("@nut-tree-fork/nut-js");
    const originalPointer = await mouse.getPosition();
    const dragRegion = await popup.getByTestId("quick-conversation-drag").evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      return {
        x: bounds.x + 40,
        y: bounds.y + bounds.height / 2,
        style: getComputedStyle(node).getPropertyValue("app-region"),
      };
    });
    assert.equal(dragRegion.style, "drag");
    const geometry = await electron.evaluate(({ BrowserWindow }, region) => {
      const win = BrowserWindow.getAllWindows().find((w) => w !== globalThis.owner);
      const before = win.getBounds();
      win.focus();
      const x = Math.round(before.x + region.x),
        y = Math.round(before.y + region.y);
      // Windows 的 Node 鼠标驱动使用逻辑坐标，与 Electron bounds 一致；再转物理像素会在缩放屏幕点错标题区。
      return { before, from: { x, y }, to: { x: x + 70, y: y + 50 } };
    }, dragRegion);
    try {
      await mouse.setPosition(new Point(geometry.from.x, geometry.from.y));
      await mouse.pressButton(MouseButton.LEFT);
      await mouse.move(straightTo(new Point(geometry.to.x, geometry.to.y)));
      await mouse.releaseButton(MouseButton.LEFT);
    } finally {
      await mouse.releaseButton(MouseButton.LEFT);
      await mouse.setPosition(originalPointer);
    }
    const moved = await electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w !== globalThis.owner)
        .getBounds(),
    );
    assert.ok(
      moved.x !== geometry.before.x || moved.y !== geometry.before.y,
      "系统鼠标拖动标题区应移动原生窗口",
    );
  }
  const file = join(directory, "投递文件.txt");
  await writeFile(file, "native attachment");
  await popup.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.id = "native-drop-source";
    input.hidden = true;
    document.body.append(input);
  });
  await popup.locator("#native-drop-source").setInputFiles(file);
  await popup.evaluate(() => {
    const input = document.getElementById("native-drop-source");
    const transfer = new DataTransfer();
    transfer.items.add(input.files[0]);
    input.remove();
    const target = document.querySelector('[data-testid="quick-conversation-native"]');
    for (const type of ["dragover", "drop"])
      target.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
  });
  await popup.getByText("投递文件.txt", { exact: true }).waitFor();
  await nativeEditor.fill("带文件草稿");
  // 隐藏动作会迁走鼠标事件所在的 document；用 DOM click 后分别验证宿主 DOM 与原生可见性，避免等待旧 CDP 输入 surface 的 ACK。
  await popup.getByTestId("quick-conversation-hide").evaluate((button) => button.click());
  await page.getByTestId("v4-composer-input").waitFor();
  assert.equal(await editor.evaluate((node) => node === globalThis.__nativeQuickEditor), true);
  assert.equal(await editor.innerText(), "带文件草稿");
  assert.equal(
    await electron.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w !== globalThis.owner)
        .isVisible(),
    ),
    false,
  );
  if (process.platform === "win32") {
    const registered = await electron.evaluate(({ globalShortcut }) => {
      globalThis.configureKeys({ openQuickConversation: ["CmdOrCtrl+Alt+Shift+F9"] }, false);
      return globalShortcut.isRegistered("CmdOrCtrl+Alt+Shift+F9");
    });
    assert.equal(registered, true);
    await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^%+{F9}')",
      ],
      { windowsHide: true },
    );
  } else await electron.evaluate(() => globalThis.wake());
  await nativeEditor.waitFor();
  await popup.getByTestId("v4-composer-send").click();
  await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 2);
  const sent = await page.evaluate(() => globalThis.__sendFixture.calls[1]);
  assert.equal(sent.options.attachments[0].ref, file);
  assert.equal(sent.options.attachments.length, 1);
  await nativeEditor.fill("Escape 保留");
  await popup.evaluate(() =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  await editor.waitFor();
  assert.equal(await editor.innerText(), "Escape 保留");
  assert.equal(await page.evaluate(() => globalThis.__sendFixture.stops), 0);
  await electron.evaluate(() => globalThis.wake());
  await nativeEditor.waitFor();
  await electron.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(globalThis.isQuickWindow).close(),
  );
  await editor.waitFor();
  assert.equal(popup.isClosed(), false);
  assert.equal(await editor.innerText(), "Escape 保留");
  await electron.evaluate(() => globalThis.wake());
  await nativeEditor.waitFor();
  await popup.getByTestId("quick-conversation-full").evaluate((button) => button.click());
  await editor.waitFor();
  assert.equal(await electron.evaluate(() => globalThis.owner.isVisible()), true);
  assert.equal(
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    2,
  );
  const otherEvent = electron.waitForEvent("window");
  await electron.evaluate(async ({ BrowserWindow }) => {
    const other = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: globalThis.fixturePreload,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    globalThis.other = other;
    globalThis.configureOwner(other);
    await other.loadURL(globalThis.owner.webContents.getURL());
  });
  const other = await otherEvent;
  other.setDefaultTimeout(12_000);
  watch(other);
  await assertControlDenied(other, nativeId);
  await other.getByTestId("v4-composer-input").fill("第二窗口独立草稿");
  const secondPopupEvent = electron.waitForEvent("window");
  await electron.evaluate(() => {
    globalThis.other.show();
    globalThis.other.focus();
  });
  await other.waitForFunction(() => document.hasFocus());
  await electron.evaluate(() => globalThis.wake());
  const secondPopup = await secondPopupEvent;
  assert.equal(await secondPopup.getByTestId("v4-composer-input").innerText(), "第二窗口独立草稿");
  assert.equal(await editor.innerText(), "Escape 保留");
  const secondClosed = secondPopup.waitForEvent("close");
  await electron.evaluate(() => globalThis.other.destroy());
  await secondClosed;
  await page.evaluate(async () => {
    location.hash = "same-document";
    const frame = document.createElement("iframe");
    const loaded = new Promise((resolve) =>
      frame.addEventListener("load", resolve, { once: true }),
    );
    frame.src = "data:text/html,frame";
    document.body.append(frame);
    await loaded;
    frame.remove();
  });
  assert.equal(popup.isClosed(), false);
  const closed = popup.waitForEvent("close");
  await page.evaluate(() => globalThis.__sendFixture.selectSession("changed-native-target"));
  await closed;
  await assertControlDenied(page, nativeId);
  const reloadedPopupEvent = electron.waitForEvent("window");
  await page.getByTestId("quick-conversation-open").click();
  const reloadedPopup = await reloadedPopupEvent;
  await reloadedPopup.getByTestId("v4-composer-input").waitFor();
  const reloadClosed = reloadedPopup.waitForEvent("close");
  await page.reload();
  await reloadClosed;
  assert.equal(
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    1,
  );
  assert.deepEqual(errors, []);
});
