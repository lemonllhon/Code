// 显式启用时在临时 Electron profile 验证真实 Helper，只操作本次测试创建的窗口。
// 普通 CI 在独立 Chromium 中验证测试页的真实事件和拒绝伪造事件。
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { mintBrokerSocketPath, probeHelperHealth, callBrokerMethod } from "@lcode/lcode-cua/broker";
import { CUA_DIAGNOSTIC_TEXT, hostCuaDesktopRequestSchema } from "@lcode/shared";
import { diagnoseDesktopWindow } from "../../services/src/domains/desktop-integration/cua-permission-broker/cuaWindowDiagnostics.ts";
import { inputTestPage, observeInputTest } from "../src/main/windows/cuaInputTestPage.ts";

test("diagnostic sandbox verifies browser input rather than a scripted value", async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.LCODE_TEST_BROWSER_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const name = "LCode-" + randomUUID();
  await page.goto("data:text/html;charset=utf-8," + encodeURIComponent(inputTestPage(name, true)));
  await page.evaluate(observeInputTest);
  const check = (step) => page.evaluate((step) => window.verify(step), step);
  const field = page.getByRole("textbox", { name });
  await field.click();
  assert.equal(await check("pointer"), true);
  await field.evaluate((el, text) => {
    el.value = text;
    el.dispatchEvent(new InputEvent("input"));
  }, CUA_DIAGNOSTIC_TEXT);
  assert.equal(await check("text"), false);
  await field.fill("");
  await page.keyboard.insertText(CUA_DIAGNOSTIC_TEXT);
  assert.equal(await check("text"), true);
  await page.keyboard.down("ArrowLeft");
  assert.equal(await check("down"), true);
  await page.keyboard.up("ArrowLeft");
  assert.equal(await check("up"), true);
});

// 复用已解包的 Helper 与实际鉴权、队列、stop 协议，只替换原生驱动和桌面页。
const bridgeRoot = process.env.LCODE_CUA_BRIDGE_FIXTURE_ROOT;
test(
  "input test observes the Helper interrupt receipt through the real broker",
  {
    skip: !bridgeRoot,
    timeout: 15000,
  },
  async (t) => {
    const { runHelperProcess } = await import(
      pathToFileURL(resolve(bridgeRoot, "helper-entry.js")).href
    );
    const element = {
      pid: 43,
      actions: [],
      bounds: { x: 10, y: 10, width: 120, height: 110 },
      visible: true,
      enabled: true,
      raw: {},
      children: async () => [],
    };
    const field = {
      ...element,
      role: "text_field",
      stableId: "f",
      name: "",
      editable: true,
      focused: true,
      value: "",
      async focus() {},
    };
    const win = {
      ...element,
      role: "window",
      raw: { window_id: 77, main: true },
      stableId: "77",
      name: "",
      active: true,
      children: async () => [field],
    };
    const app = {
      name: "Fixture",
      pid: 43,
      isForeground: true,
      windows: async () => [win],
      asElement: () => ({
        ...element,
        role: "application",
        name: "Fixture",
        raw: { bundle_id: "test.fixture" },
        children: async () => [win],
      }),
    };
    const events = [];
    const pressed = Promise.withResolvers();
    const sim = {
      press() {},
      chord() {},
      mouseDown() {},
      mouseUp() {},
      moveTo() {},
      scroll() {},
      drag() {},
      click() {
        events.push("click");
      },
      typeText(text) {
        field.value = text;
        events.push("text");
      },
      keyDown() {
        events.push("down");
        pressed.resolve();
      },
      keyUp() {
        events.push("up");
      },
    };
    const xa11y = { App: { list: async () => [app] }, inputSim: () => sim };
    const socketPath = mintBrokerSocketPath();
    const auth = { capability: randomUUID(), generation: 0 };
    const helper = runHelperProcess({
      args: { socketPath, parentPid: process.pid },
      platform: "win32",
      xa11y,
      waitForCredentialBootstrap: async () => auth,
    });
    const health = await Promise.race([
      probeHelperHealth(socketPath, { ...auth, timeoutMs: 3500 }),
      helper,
    ]);
    t.after(async () => {
      await callBrokerMethod({ socketPath, ...auth, method: "shutdown", params: {} });
      await helper;
    });
    if (!health.features.includes("safeInput")) {
      t.skip("Legacy helper");
      return;
    }
    const port = new EventEmitter();
    port.postMessage = (frame) => {
      const { command, requestId } = hostCuaDesktopRequestSchema.parse(frame);
      assert.equal(command.kind, "input-test");
      const respond = () =>
        port.emit("message", { data: { type: "cua-desktop-result", requestId, ok: true } });
      if (command.step === "open") {
        win.name = "LCode-" + command.testId;
        field.name = win.name;
      }
      if (command.step === "down") void pressed.promise.then(respond);
      else respond();
    };
    const result = await diagnoseDesktopWindow({
      transport: { socketPath, pid: health.pid, generation: 0, pluginAuthority: auth.capability },
      pid: 43,
      workspacePath: "/fixture",
      isCurrent: () => true,
      inputTest: { port, controller: new AbortController(), locale: "zh-CN" },
    });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(field.value, CUA_DIAGNOSTIC_TEXT);
    assert.deepEqual(events, ["click", "text", "down", "up"]);

    // 走 CLI 实际读取的凭据以及 V4 命令，验证用户接管和 SDK stop 具有不同的准入语义。
    const { sanitizeLCodeRuntimeEnv, resetCapturedLCodeCuaBrokerCredentialsForTest } =
      await import("@lcode/shared");
    const { interactionBackgroundHandlers } =
      await import("../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/commands/handlers/interaction-background.ts");
    sanitizeLCodeRuntimeEnv({
      LCODE_CUA_PERMISSION_BROKER_SOCKET: socketPath,
      LCODE_CUA_PLUGIN_AUTHORITY: auth.capability,
    });
    t.after(() => resetCapturedLCodeCuaBrokerCredentialsForTest());
    const sessionId = randomUUID(),
      turnId = randomUUID();
    const record = {
      workspace: { workspacePath: "/fixture" },
      app: { sessionId, runtime: { getActiveTurnInfo: () => ({ turnId }) } },
    };
    const context = {
      sessionId,
      turnId,
      workspaceKey: "/fixture",
      runtimeScope: "main",
      clientMode: "desktop-continuous",
      deliveryKind: "desktop-continuous",
    };
    const execute = (method, input, owner = context) =>
      callBrokerMethod({
        socketPath,
        ...auth,
        method: "execute",
        timeoutMs: 17000,
        params: { context: owner, method, input, deadlineAtMs: Date.now() + 17000 },
      });
    const down = Promise.withResolvers();
    sim.keyDown = () => {
      events.push("hold");
      down.resolve();
    };
    const held = assert.rejects(
      execute("key", {
        app_ref: { pid: 43, window_id: 77 },
        text: "ArrowLeft",
        hold_seconds: 6,
        repeat: 2,
      }),
      { code: "controller_busy", possiblySent: true },
    );
    await down.promise;
    await interactionBackgroundHandlers.takeOverComputerUse(
      { getRecord: () => record, getActiveCuaTurn: () => turnId },
      { type: "takeOverComputerUse", sessionId, payload: { expectedTurnId: turnId } },
    );
    await held;
    await assert.rejects(
      execute("key", { app_ref: { pid: 43, window_id: 77 }, text: "ArrowLeft" }),
      { code: "controller_busy", retryable: false },
    );
    assert.deepEqual(events.slice(4), ["hold", "up"]);
    assert.equal(
      (await execute("stop_computer_control", {}, { ...context, turnId: "next" })).structuredContent
        .stopped,
      true,
    );
  },
);

const root = process.env.LCODE_CUA_DIAGNOSTIC_E2E_ROOT;
test(
  "native input must be seen by the isolated Electron field and stopped mid-key",
  { skip: !root || process.platform !== "win32", timeout: 45000 },
  async (t) => {
    const path = join(await mkdtemp(join(tmpdir(), "lcode-cua-input-")), "app.cjs");
    const profile = resolve(path, "..");
    let child, exited, shutdown;
    t.after(async () => {
      try {
        if (child?.connected) child.send({ command: { step: "close" } });
        if (exited && child.exitCode === null) {
          const timer = setTimeout(() => child.kill(), 4000);
          try {
            await exited;
          } finally {
            clearTimeout(timer);
          }
        }
        await shutdown?.();
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 3 });
      }
    });
    const { runHelperProcess } = await import(pathToFileURL(resolve(root, "helper-entry.js")).href);
    // 使用与打包进程一致的 Helper 原生加载路径。
    const socketPath = mintBrokerSocketPath();
    const auth = { capability: randomUUID(), generation: 0 };
    const helper = runHelperProcess({
      args: { socketPath, parentPid: process.pid },
      waitForCredentialBootstrap: async () => auth,
    });
    const health = await Promise.race([
      probeHelperHealth(socketPath, { ...auth, timeoutMs: 3500 }),
      helper,
    ]);
    shutdown = async () => {
      await callBrokerMethod({ socketPath, ...auth, method: "shutdown", params: {} });
      await helper;
    };
    assert.ok(health.features.includes("safeInput") && health.features.includes("interrupt"));
    await writeFile(
      path,
      `
    const {app,BrowserWindow,powerMonitor}=require("electron");
    app.commandLine.appendSwitch("force-renderer-accessibility");
    process.on("disconnect",()=>app.quit());
    app.whenReady().then(()=>{
      let win,active;
      const response=(requestId,ok)=>process.send({type:"cua-desktop-result",requestId,ok});
      process.on("message",async({requestId,command,page,observe})=>{
        const {step,testId}=command;
        if(step==="close"){app.quit();return;}
        if(step==="open"){
          if(powerMonitor.getSystemIdleTime()<15){process.send({guard:"recent-input"});response(requestId,false);return;}
          active=testId;
          win=new BrowserWindow({width:500,height:320,title:"LCode-"+testId,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
          win.once("blur",()=>response(active,false));
          win.once("closed",()=>app.quit());
          await win.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(page));
          await win.webContents.executeJavaScript(observe);
          await win.webContents.executeJavaScript("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
          if(!win.isFocused())process.send({guard:"no-focus"});
          response(requestId,win.isFocused());
        }else{
          const ok=active===testId&&win?.isFocused()&&await win.webContents.executeJavaScript("window.verify("+JSON.stringify(step)+")");
          response(requestId,!!ok);
        }
      });
      process.send("ready");
    });
  `,
    );
    const electron = createRequire(import.meta.url)("electron");
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    child = fork(path, ["--user-data-dir=" + join(profile, "data")], {
      cwd: profile,
      execPath: electron,
      execArgv: [],
      env,
      silent: true,
    });
    exited = once(child, "exit");
    assert.equal(
      (await once(child, "message", { signal: AbortSignal.timeout(10000) }))[0],
      "ready",
    );
    const port = new EventEmitter();
    child.on("message", (data) => {
      if (data.guard) t.diagnostic(data.guard);
      else port.emit("message", { data });
    });
    port.postMessage = (frame) => {
      const { command } = hostCuaDesktopRequestSchema.parse(frame);
      assert.equal(command.kind, "input-test");
      if (command.step !== "close")
        child.send({
          ...frame,
          page: inputTestPage("LCode-" + command.testId, true),
          observe: observeInputTest,
        });
    };
    const result = await diagnoseDesktopWindow({
      transport: { socketPath, pid: health.pid, generation: 0, pluginAuthority: auth.capability },
      pid: child.pid,
      workspacePath: profile,
      isCurrent: () => child.connected,
      inputTest: { port, controller: new AbortController(), locale: "zh-CN" },
    });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.input.interrupt, "passed");
  },
);
