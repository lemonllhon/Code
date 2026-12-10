import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { loadXa11y } from "../../xa11y-native-loader.js";
import { createXa11yProducer } from "./producer/xa11y-producer.js";

// 显式运行真实桌面验收；所有输入仅发送到本测试创建、按 PID/window_id 隔离的窗口。
test(
  "Windows 原生 Helper 仅在测试目标聚焦后输入，前台拒绝时无输入",
  {
    timeout: 45_000,
    skip: process.platform !== "win32" || process.env.LCODE_CUA_FOREGROUND_E2E !== "1",
  },
  async (t) => {
    const require = createRequire(new URL("../../../desktop/package.json", import.meta.url));
    const { _electron } = require("playwright-core");
    const root = await mkdtemp(join(tmpdir(), "lcode-cua-focus-"));
    const entry = join(root, "fixture.cjs");
    await writeFile(
      entry,
      `const {app,BrowserWindow}=require('electron');
app.commandLine.appendSwitch('force-renderer-accessibility');
app.whenReady().then(async()=>{
  for(const title of ['Lemon Control Fixture','Lemon Focus Owner']) {
    const win=new BrowserWindow({width:640,height:400});
    await win.loadURL('data:text/html,'+encodeURIComponent('<title>'+title+'</title><label>Fixture input<input aria-label="Fixture input"></label>'));
  }
});
app.on('window-all-closed',()=>app.quit());`,
    );
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const app = await _electron.launch({
      executablePath: require("electron"),
      args: [entry, "--user-data-dir=" + join(root, "profile")],
      env,
    });
    const producer = createXa11yProducer();
    t.after(async () => {
      await producer.dispose();
      await app.close();
      assert.ok(relative(tmpdir(), root).startsWith("lcode-cua-focus-"));
      await rm(root, { recursive: true, force: true });
    });
    if (app.windows().length < 2) await app.waitForEvent("window");
    const windows = app.windows();
    await Promise.all(windows.map((page) => page.waitForLoadState()));
    const target = windows.find((page) => page.url().includes("Lemon%20Control%20Fixture"));
    const other = windows.find((page) => page !== target);
    assert.ok(target && other);
    const context = { workspaceKey: "fixture", sessionId: "fixture" };
    const pid = await app.evaluate(() => process.pid);
    const nativeWindows = await producer.dispatch("list_windows", { app_ref: { pid } }, context);
    const window = nativeWindows.find((window) => window.title === "Lemon Control Fixture");
    assert.ok(Number.isSafeInteger(window?.window_id));
    assert.equal(window.focused, false);
    const app_ref = { pid, window_id: window.window_id };
    const xa11y = await loadXa11y();
    const omittedFromInventory = createXa11yProducer({
      loadXa11y: async () => ({
        App: {
          list: async () => (await xa11y.App.list()).filter((item) => item.pid !== pid),
          byPid: (targetPid, options) => xa11y.App.byPid(targetPid, options),
        },
      }),
    });
    t.after(() => omittedFromInventory.dispose());
    const attachedState = await omittedFromInventory.dispatch(
      "get_app_state",
      { app_ref },
      context,
    );
    assert.equal(attachedState.app.pid, pid);
    assert.equal(attachedState.window.window_id, window.window_id);
    const state = await producer.dispatch("get_app_state", { app_ref }, context);
    const field = state.elements.find((row) => row.name === "Fixture input" && row.editable);
    assert.ok(field, "native UIA must expose our editable fixture input");
    let expected = "fixture only";
    try {
      await producer.dispatch(
        "type",
        {
          app_ref,
          target: field.index,
          text: expected,
          strategy: "event",
          return_state: "none",
        },
        context,
      );
    } catch (error) {
      // 系统前台锁或人工切窗可以合法拒绝聚焦；验证此分支确实没有把输入发往任意窗口。
      assert.equal(error.code, "FOREGROUND_REQUIRED");
      assert.equal(error.actionSent, false);
      expected = "";
      t.diagnostic("Windows foreground policy refused focus; verified fail-closed input.");
    }
    assert.equal(await target.locator("input").inputValue(), expected);
    assert.equal(await other.locator("input").inputValue(), "");
  },
);
