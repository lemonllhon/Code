/* eslint-disable max-lines -- 14 个方法共享一套 mock 图与 session owner，集中测试能显式证明覆盖完整词表。 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHelperBackend } from "../../../helper-entry.js";
import { createPasteAdapter } from "../helper-permissions.js";
import {
  XA11Y_PRODUCER_METHODS,
  Xa11yProducerError,
  createXa11yProducer,
} from "./xa11y-producer.js";

const context = (sessionId = "session-a") => ({ workspaceKey: "workspace", sessionId });
const appRef = (extra = {}) => ({ pid: 42, window_id: 7, ...extra });

class MockElement {
  constructor(input, log) {
    this.role = input.role;
    this.name = input.name ?? null;
    this.value = input.value ?? null;
    this.description = input.description ?? null;
    this.stableId = input.stableId ?? null;
    this.pid = input.pid ?? 42;
    this.actions = input.actions ?? [];
    this.bounds = input.bounds ?? null;
    this.raw = input.raw ?? {};
    this.enabled = input.enabled ?? true;
    this.visible = input.visible ?? true;
    this.focused = input.focused ?? false;
    this.active = input.active ?? false;
    this.checked = input.checked ?? null;
    this.selected = input.selected ?? false;
    this.expanded = input.expanded ?? null;
    this.editable = input.editable ?? false;
    this.focusable = input.focusable ?? true;
    this._children = input.children ?? [];
    this._log = log;
    this._staleAction = undefined;
  }

  async children() {
    return this._children;
  }

  async press() {
    if (this._staleAction === "press") throw namedError("SelectorNotMatchedError", "stale");
    this._log.push(["element.press", this.stableId]);
  }

  async focus() {
    this._log.push(["element.focus", this.stableId]);
  }

  async typeText(text) {
    this._log.push(["element.typeText", this.stableId, text]);
    this.value = `${this.value ?? ""}${text}`;
  }

  async setValue(value) {
    this._log.push(["element.setValue", this.stableId, value]);
    this.value = value;
  }

  async selectText(start, end) {
    this._log.push(["element.selectText", this.stableId, start, end]);
  }

  async performAction(action) {
    this._log.push(["element.performAction", this.stableId, action]);
  }
}

class MockApp {
  constructor(input) {
    this.name = input.name;
    this.pid = input.pid;
    this.isForeground = input.isForeground;
    this._root = input.root;
    this._windows = input.windows;
  }

  asElement() {
    return this._root;
  }

  async windows() {
    return this._windows;
  }
}

function namedError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function createFixture() {
  const log = [];
  const label = new MockElement(
    { role: "text", name: "Submit label", stableId: "label", focusable: false },
    log,
  );
  const button = new MockElement(
    {
      role: "button",
      name: "Submit",
      stableId: "button",
      actions: ["show_menu", "press"],
      bounds: { x: 20, y: 20, width: 60, height: 30 },
      children: [label],
    },
    log,
  );
  const field = new MockElement(
    {
      role: "text_field",
      name: "Query",
      value: "abcd",
      stableId: "field",
      actions: ["set_value", "select_text"],
      editable: true,
      focused: true,
      bounds: { x: 20, y: 60, width: 120, height: 30 },
    },
    log,
  );
  const scroller = new MockElement(
    {
      role: "scroll_area",
      name: "Results",
      stableId: "scroller",
      actions: ["scroll_down"],
      bounds: { x: 0, y: 100, width: 200, height: 100 },
    },
    log,
  );
  const window = new MockElement(
    {
      role: "window",
      name: "Notes",
      stableId: "7",
      active: true,
      raw: { window_id: 7, main: true, subrole: "standard_window" },
      bounds: { x: 10, y: 20, width: 200, height: 100 },
      children: [button, field, scroller],
    },
    log,
  );
  const root = new MockElement(
    {
      role: "application",
      name: "Notes",
      stableId: "app-42",
      raw: { bundle_id: "com.example.notes" },
      children: [window],
    },
    log,
  );
  const app = new MockApp({ name: "Notes", pid: 42, isForeground: true, root, windows: [window] });
  const input = {
    async click(target, options) {
      log.push(["input.click", target, options]);
    },
    async moveTo(target) {
      log.push(["input.moveTo", target]);
    },
    async drag(from, to, options) {
      log.push(["input.drag", from, to, options]);
    },
    async mouseDown(button) {
      log.push(["input.mouseDown", button]);
    },
    async mouseUp(button) {
      log.push(["input.mouseUp", button]);
    },
    async scroll(target, dx, dy) {
      log.push(["input.scroll", target, dx, dy]);
    },
    async press(key) {
      log.push(["input.press", key]);
    },
    async chord(key, held) {
      log.push(["input.chord", key, held]);
    },
    async keyDown(key) {
      log.push(["input.keyDown", key]);
    },
    async keyUp(key) {
      log.push(["input.keyUp", key]);
    },
    async typeText(text) {
      log.push(["input.typeText", text]);
    },
  };
  const fixture = {
    apps: [app],
    app,
    root,
    window,
    button,
    field,
    scroller,
    input,
    log,
    screenshotFails: false,
    loadCount: 0,
    pasteCalls: [],
    accessCalls: [],
    stopCalls: [],
    ids: 0,
  };
  fixture.module = {
    App: {
      async list() {
        return fixture.apps;
      },
    },
    inputSim() {
      return input;
    },
    async screenshot({ element }) {
      assert.equal(element, fixture.window);
      if (fixture.screenshotFails) throw namedError("PlatformError", "capture failed");
      return {
        width: 200,
        height: 100,
        mappingAvailable: true,
        imageToDesktop(x, y) {
          return [x + 10, y + 20];
        },
        toPng() {
          return Buffer.from("mock-png");
        },
      };
    },
  };
  fixture.createProducer = (overrides = {}) =>
    createXa11yProducer({
      async loadXa11y() {
        fixture.loadCount += 1;
        return fixture.module;
      },
      randomUUID() {
        fixture.ids += 1;
        return `id-${fixture.ids}`;
      },
      async requestAccess(inputValue) {
        fixture.accessCalls.push(inputValue);
        return { ready: true, accessibility: "granted", screenRecording: "granted" };
      },
      async paste(inputValue) {
        fixture.pasteCalls.push(inputValue);
      },
      async stop(inputValue) {
        fixture.stopCalls.push(inputValue);
      },
      async delay(milliseconds) {
        fixture.log.push(["delay", milliseconds]);
      },
      ...overrides,
    });
  return fixture;
}

async function observe(producer, sessionId = "session-a", overrides = {}) {
  return producer.dispatch(
    "get_app_state",
    { app_ref: appRef(), disable_diffing: true, ...overrides },
    context(sessionId),
  );
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof Xa11yProducerError);
    assert.equal(error.code, code);
    return true;
  });
}

test("后台事件输入聚焦同一窗口一次并复核；语义动作和观察不切换焦点", async () => {
  const fixture = createFixture();
  fixture.app.isForeground = false;
  fixture.window.active = false;
  fixture.window.focus = async () => {
    fixture.log.push(["target.focus"]);
    fixture.app.isForeground = true;
    fixture.window.active = true;
  };
  const producer = fixture.createProducer();
  await observe(producer, "session-a", { include_screenshot: true });
  await producer.dispatch(
    "left_click",
    { app_ref: appRef(), target: 1, return_state: "none" },
    context(),
  );
  assert.equal(
    fixture.log.some(([kind]) => kind === "target.focus"),
    false,
  );
  await producer.dispatch(
    "left_click",
    { app_ref: appRef(), target: [30, 30], return_state: "none" },
    context(),
  );
  await producer.dispatch("key", { app_ref: appRef(), text: "A", return_state: "none" }, context());
  assert.equal(fixture.log.filter(([kind]) => kind === "target.focus").length, 1);
  assert.equal(fixture.log.filter(([kind]) => kind === "input.click").length, 1);
  assert.equal(fixture.log.filter(([kind]) => kind === "input.press").length, 1);
});

for (const failure of ["denied", "ineffective", "geometry", "missing"]) {
  test(`聚焦 ${failure} 时不发送原始输入、不重试或切换到其他窗口`, async () => {
    const fixture = createFixture();
    fixture.app.isForeground = false;
    fixture.window.active = false;
    let attempts = 0;
    fixture.window.focus = async () => {
      attempts++;
      if (failure === "denied") throw namedError("PlatformError", "foreground lock");
      if (failure === "ineffective") return;
      fixture.app.isForeground = true;
      fixture.window.active = true;
      if (failure === "geometry") fixture.window.bounds = { ...fixture.window.bounds, x: 100 };
      if (failure === "missing") fixture.app._windows = [];
    };
    const producer = fixture.createProducer();
    await observe(producer, "session-a", { include_screenshot: true });
    await assert.rejects(
      producer.dispatch("left_click", { app_ref: appRef(), target: [30, 30] }, context()),
      (error) => {
        assert.ok(["FOREGROUND_REQUIRED", "STALE_STATE"].includes(error.code));
        assert.equal(error.actionSent, false);
        return true;
      },
    );
    assert.equal(attempts, 1);
    assert.equal(
      fixture.log.some(([kind]) => kind.startsWith("input.")),
      false,
    );
  });
}

test("exports the complete 0.1.0 method vocabulary", () => {
  assert.deepEqual(XA11Y_PRODUCER_METHODS, [
    "list_apps",
    "list_windows",
    "get_app_state",
    "left_click",
    "left_click_drag",
    "scroll",
    "type",
    "set_value",
    "select_text",
    "key",
    "paste",
    "perform_action",
    "request_access",
    "stop_computer_control",
  ]);
});

test("validates before lazy native import and resolves AppRef strictly", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();

  await expectCode(
    producer.dispatch("list_apps", { unexpected: true }, context()),
    "INVALID_REQUEST",
  );
  assert.equal(fixture.loadCount, 0);
  assert.deepEqual(await producer.dispatch("list_apps", {}, context()), [
    { pid: 42, name: "Notes", bundle_id: "com.example.notes", active: true },
  ]);
  assert.equal(fixture.loadCount, 1);

  const duplicateRoot = new MockElement(
    { role: "application", raw: { bundle_id: "com.example.other" } },
    fixture.log,
  );
  const duplicateWindow = new MockElement(
    {
      role: "window",
      name: "Other Notes",
      stableId: "9",
      raw: { window_id: 9 },
      bounds: { x: 0, y: 0, width: 100, height: 100 },
    },
    fixture.log,
  );
  fixture.apps.push(
    new MockApp({
      name: "Notes",
      pid: 99,
      isForeground: false,
      root: duplicateRoot,
      windows: [duplicateWindow],
    }),
  );
  await expectCode(
    producer.dispatch("list_windows", { app_ref: { name: "Notes" } }, context()),
    "AMBIGUOUS_APP",
  );
  assert.equal(
    (
      await producer.dispatch(
        "list_windows",
        { app_ref: { bundle_id: "com.example.notes" } },
        context(),
      )
    )[0].window_id,
    7,
  );
  await expectCode(
    producer.dispatch("list_windows", { app_ref: { window_id: 7 } }, context()),
    "INVALID_APP",
  );
});

test("get_app_state launches a missing installed app once and merges concurrent callers", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  let releaseLaunch;
  const launchCalls = [];
  const launcher = {
    async launch(ref) {
      launchCalls.push(ref);
      await new Promise((resolve) => {
        releaseLaunch = resolve;
      });
      fixture.apps = [fixture.app];
    },
    async dispose() {},
  };
  const producer = fixture.createProducer({ launcher, launchPollAttempts: 2 });
  const first = producer.dispatch(
    "get_app_state",
    { app_ref: { name: "Notes" }, disable_diffing: true },
    context("launch-a"),
  );
  const second = producer.dispatch(
    "get_app_state",
    { app_ref: { name: " Notes " }, disable_diffing: true },
    context("launch-b"),
  );
  while (!releaseLaunch) await new Promise((resolve) => setImmediate(resolve));
  releaseLaunch();

  const states = await Promise.all([first, second]);
  assert.equal(launchCalls.length, 1);
  assert.deepEqual(launchCalls[0], { name: "Notes" });
  assert.deepEqual(
    states.map((state) => state.app.pid),
    [42, 42],
  );
});

test("launch readiness uses the selected installed identity instead of the raw lookup text", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  fixture.app.name = "QQ";
  // 修复依据：QQScLauncher 启动器后缀归一化与 AppUserModelID 仅属于 Windows 平台语义，
  // 显式绑定 platform: "win32" 避免在 Linux/macOS runner 上落入宿主 process.platform。
  const producer = fixture.createProducer({
    platform: "win32",
    launcher: {
      async launch() {
        fixture.apps = [fixture.app];
        return {
          name: "QQScLauncher",
          appId: "Tencent.QQScLauncher_abc!QQScLauncher",
        };
      },
      async dispose() {},
    },
    launchPollAttempts: 2,
  });

  const state = await producer.dispatch(
    "get_app_state",
    { app_ref: { name: "qq launcher" }, disable_diffing: true },
    context(),
  );
  assert.equal(state.app.name, "QQ");
});

test("launch readiness treats Linux desktop ids with or without the suffix as equal", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  fixture.app.name = "Runtime Process";
  fixture.root.raw.bundle_id = "org.example.App";
  const producer = fixture.createProducer({
    platform: "linux",
    launcher: {
      async launch() {
        fixture.apps = [fixture.app];
        return {
          name: "Desktop Entry",
          desktopId: "org.example.App.desktop",
          executable: "example-app",
        };
      },
      async dispose() {},
    },
    launchPollAttempts: 2,
  });

  const state = await producer.dispatch(
    "get_app_state",
    { app_ref: { bundle_id: "org.example.App.desktop" }, disable_diffing: true },
    context(),
  );
  assert.equal(state.app.bundle_id, "org.example.App");
});

test("an already-running normalized Windows app is reused without launching it again", async () => {
  const fixture = createFixture();
  fixture.app.name = "QQLauncher";
  let launchCount = 0;
  const producer = fixture.createProducer({
    platform: "win32",
    launcher: {
      async launch() {
        launchCount += 1;
      },
      async dispose() {},
    },
  });

  const state = await producer.dispatch(
    "get_app_state",
    { app_ref: { name: "QQ" }, disable_diffing: true },
    context(),
  );
  assert.equal(state.app.name, "QQLauncher");
  assert.equal(launchCount, 0);
});

test("a localized Windows app name reuses the matching running executable identity", async () => {
  const fixture = createFixture();
  fixture.app.name = "Weixin";
  let launchCount = 0;
  const producer = fixture.createProducer({
    platform: "win32",
    launcher: {
      async resolve() {
        return { name: "Weixin", appId: "D:\\Tencent\\Weixin\\Weixin.exe" };
      },
      async launch() {
        launchCount += 1;
      },
      async dispose() {},
    },
  });

  const state = await producer.dispatch(
    "get_app_state",
    { app_ref: { name: "微信" }, disable_diffing: true },
    context(),
  );
  assert.equal(state.app.name, "Weixin");
  assert.equal(launchCount, 0);
});

test("a localized Windows name can bind through a unique live window title", async () => {
  const fixture = createFixture();
  fixture.app.name = "Weixin";
  fixture.window.name = "微信";
  let launchCount = 0;
  const producer = fixture.createProducer({
    platform: "win32",
    launcher: {
      async launch() {
        launchCount += 1;
      },
      async dispose() {},
    },
  });

  const state = await producer.dispatch(
    "get_app_state",
    { app_ref: { name: "微信" }, disable_diffing: true },
    context(),
  );
  assert.equal(state.app.name, "Weixin");
  assert.equal(state.window.title, "微信");
  assert.equal(launchCount, 0);
});

test("a localized title selects the intended window when a custom app exposes siblings", async () => {
  const fixture = createFixture();
  fixture.app.name = "Weixin";
  fixture.window.name = "微信";
  fixture.window.stableId = "hwnd:0x2a";
  delete fixture.window.raw.window_id;
  const mediaWindow = new MockElement(
    {
      role: "window",
      name: "图片和视频",
      stableId: "hwnd:0x2b",
      focused: true,
      children: [],
      raw: {},
    },
    fixture.log,
  );
  fixture.app._windows = [fixture.window, mediaWindow];
  const producer = fixture.createProducer({
    platform: "win32",
    launcher: {
      async launch() {
        throw new Error("title match should avoid launch");
      },
      async dispose() {},
    },
  });

  const state = await producer.dispatch(
    "get_app_state",
    { app_ref: { name: "微信" }, disable_diffing: true },
    context(),
  );
  assert.equal(state.window.title, "微信");
  assert.equal(state.window.window_id, 42);
});

test("launch readiness rejects ambiguous normalized live app identities", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  fixture.app.name = "QQ";
  const duplicate = new MockApp({
    name: "QQLauncher",
    pid: 43,
    isForeground: false,
    root: fixture.root,
    windows: [fixture.window],
  });
  const producer = fixture.createProducer({
    platform: "win32",
    launcher: {
      async launch() {
        fixture.apps = [fixture.app, duplicate];
        return { name: "QQScLauncher" };
      },
      async dispose() {},
    },
    launchPollAttempts: 2,
  });

  await expectCode(
    producer.dispatch(
      "get_app_state",
      { app_ref: { name: "qq launcher" }, disable_diffing: true },
      context(),
    ),
    "AMBIGUOUS_APP",
  );
});

test("launch readiness waits for a uniquely selectable window after the process appears", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  fixture.app._windows = [];
  let delayCount = 0;
  const producer = fixture.createProducer({
    launcher: {
      async launch() {
        fixture.apps = [fixture.app];
        return { name: "Notes" };
      },
      async dispose() {},
    },
    launchPollAttempts: 3,
    async delay(milliseconds) {
      fixture.log.push(["delay", milliseconds]);
      delayCount += 1;
      if (delayCount === 1) fixture.app._windows = [fixture.window];
    },
  });

  const state = await producer.dispatch(
    "get_app_state",
    { app_ref: { name: "Notes" }, disable_diffing: true },
    context(),
  );
  assert.equal(state.window.window_id, 7);
  assert.equal(delayCount, 1);
});

test("only the initial get_app_state lookup may launch", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  let launchCount = 0;
  const producer = fixture.createProducer({
    launcher: {
      async launch() {
        launchCount += 1;
      },
      async dispose() {},
    },
    launchPollAttempts: 1,
  });

  await expectCode(
    producer.dispatch("list_windows", { app_ref: { name: "Notes" } }, context()),
    "APP_NOT_FOUND",
  );
  await expectCode(
    producer.dispatch("get_app_state", { app_ref: { pid: 42 }, disable_diffing: true }, context()),
    "APP_NOT_FOUND",
  );
  assert.equal(launchCount, 0);
});

test("Windows can resolve the exact PID through xa11y when the app inventory omitted it", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  const lookups = [];
  fixture.module.App.byPid = async (pid, options) => {
    lookups.push({ pid, options });
    return fixture.app;
  };
  const producer = fixture.createProducer({ platform: "win32" });
  const windows = await producer.dispatch("list_windows", { app_ref: { pid: 42 } }, context());
  assert.deepEqual(
    windows.map((window) => window.window_id),
    [7],
  );
  const state = await observe(producer);
  assert.equal(state.app.pid, 42);
  assert.equal(state.window.window_id, 7);
  assert.deepEqual(
    lookups,
    Array.from({ length: 2 }, () => ({ pid: 42, options: { timeout: 0 } })),
  );
  await expectCode(
    observe(producer, "session-a", { app_ref: appRef({ window_id: 99 }) }),
    "STALE_STATE",
  );
  assert.deepEqual(fixture.log, []);
});

test("a stale PID cannot rebind another process by name or start an app", async () => {
  const fixture = createFixture();
  fixture.module.App.byPid = async () => fixture.app;
  const producer = fixture.createProducer({
    platform: "win32",
    launcher: { launch: () => assert.fail("explicit PID must never launch") },
  });
  const app_ref = { pid: 77, name: "Notes" };
  await assert.rejects(producer.dispatch("get_app_state", { app_ref }, context()), (error) => {
    assert.equal(error.code, "APP_NOT_FOUND");
    assert.match(error.message, /list_apps/u);
    assert.equal(error.actionSent, false);
    return true;
  });
  await expectCode(
    observe(producer, "session-a", { app_ref: appRef({ name: "Other notes" }) }),
    "APP_NOT_FOUND",
  );
  assert.deepEqual(fixture.log, []);
});

test("rechecks capture bounds after the Windows PID foreground lookup", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  fixture.module.App.byPid = async () => fixture.app;
  fixture.module.App.foreground = async () => {
    fixture.window.bounds.x = 400;
    return fixture.app;
  };
  const producer = fixture.createProducer({ platform: "win32" });
  await observe(producer, "session-a", { include_screenshot: true });
  await assert.rejects(
    producer.dispatch("left_click", { app_ref: appRef(), target: [5, 5] }, context()),
    { code: "STALE_STATE", actionSent: false },
  );
  assert.deepEqual(fixture.log, []);
});

test("Windows direct lookup distinguishes no match from a provider permission error", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  const producer = fixture.createProducer({ platform: "win32" });
  const list = () => producer.dispatch("list_windows", { app_ref: appRef() }, context());
  fixture.module.App.byPid = async () => {
    throw namedError("SelectorNotMatchedError", "missing");
  };
  await expectCode(list(), "APP_NOT_FOUND");
  fixture.module.App.byPid = async () => {
    throw namedError("PermissionDeniedError", "denied");
  };
  await expectCode(list(), "PERMISSION_DENIED");
});

test("Windows exact PID attachment still requires native foreground confirmation for input", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  fixture.app.isForeground = false;
  fixture.module.App.byPid = async () => fixture.app;
  let foregroundPid = 99;
  fixture.module.App.foreground = async () => ({ pid: foregroundPid });
  const producer = fixture.createProducer({ platform: "win32" });
  await observe(producer);
  const key = () => producer.dispatch("key", { text: "Enter", app_ref: appRef() }, context());
  await expectCode(key(), "FOREGROUND_REQUIRED");
  assert.equal(
    fixture.log.some(([call]) => call === "input.press"),
    false,
  );
  foregroundPid = 42;
  await key();
  assert.equal(fixture.log.filter(([call]) => call === "input.press").length, 1);
});

test("window lookup reports the missing app_ref and discovery step before native loading", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  for (const params of [{}, { app_ref: "Notes" }]) {
    await assert.rejects(producer.dispatch("list_windows", params, context()), (error) => {
      assert.equal(error.code, "INVALID_REQUEST");
      assert.match(error.message, /list_apps\(\{\}\)/u);
      assert.match(error.message, /app_ref: \{ pid \}/u);
      assert.equal(error.actionSent, false);
      return true;
    });
  }
  assert.equal(fixture.loadCount, 0);
});

test("launch timeout is bounded, reported as APP_NOT_READY and does not poison later attempts", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  let launchCount = 0;
  const producer = fixture.createProducer({
    launcher: {
      async launch() {
        launchCount += 1;
      },
      async dispose() {},
    },
    launchPollAttempts: 2,
    launchPollIntervalMs: 5,
  });
  const input = {
    app_ref: { bundle_id: "com.example.notes" },
    disable_diffing: true,
  };

  await expectCode(producer.dispatch("get_app_state", input, context()), "APP_NOT_READY");
  await expectCode(producer.dispatch("get_app_state", input, context()), "APP_NOT_READY");
  assert.equal(launchCount, 2);
  assert.deepEqual(
    fixture.log.filter(([name]) => name === "delay"),
    [
      ["delay", 5],
      ["delay", 5],
    ],
  );
});

test("dispose aborts an in-flight launch poll and disposes the launcher", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  let disposeCount = 0;
  let polling;
  const producer = fixture.createProducer({
    launcher: {
      async launch() {},
      async dispose() {
        disposeCount += 1;
      },
    },
    launchPollAttempts: 20,
    delay() {
      polling = true;
      return new Promise(() => {});
    },
  });
  const pending = producer.dispatch(
    "get_app_state",
    { app_ref: { name: "Notes" }, disable_diffing: true },
    context(),
  );
  while (!polling) await new Promise((resolve) => setImmediate(resolve));
  await producer.dispose();

  await expectCode(pending, "CONTROL_STOPPED");
  assert.equal(disposeCount, 1);
});

test("dispose fences an in-flight application enumeration", async () => {
  const fixture = createFixture();
  let releaseList;
  let markListStarted;
  const listStarted = new Promise((resolve) => {
    markListStarted = resolve;
  });
  fixture.module.App.list = async () => {
    markListStarted();
    return await new Promise((resolve) => {
      releaseList = () => resolve([fixture.app]);
    });
  };
  const producer = fixture.createProducer();
  const pending = producer.dispatch(
    "get_app_state",
    { app_ref: appRef(), disable_diffing: true },
    context(),
  );
  await listStarted;
  await producer.dispose();
  releaseList();

  await expectCode(pending, "CONTROL_STOPPED");
});

test("lists real window fields and returns deterministic state plus mapped PNG frame", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();

  assert.deepEqual(await producer.dispatch("list_windows", { app_ref: { pid: 42 } }, context()), [
    {
      index: 0,
      window_id: 7,
      title: "Notes",
      bounds: [10, 20, 200, 100],
      main: true,
      focused: true,
      onscreen: true,
      subrole: "standard_window",
    },
  ]);
  const state = await observe(producer, "session-a", { include_screenshot: true });
  assert.equal(state.mode, "full");
  assert.deepEqual(
    state.elements.map(({ index, role, parent_index }) => ({ index, role, parent_index })),
    [
      { index: 0, role: "window", parent_index: null },
      { index: 1, role: "button", parent_index: 0 },
      { index: 2, role: "text", parent_index: 1 },
      { index: 3, role: "text_field", parent_index: 0 },
      { index: 4, role: "scroll_area", parent_index: 0 },
    ],
  );
  assert.equal(state.screenshot.data, Buffer.from("mock-png").toString("base64"));
  assert.equal(state.screenshot.mime_type, "image/png");
  assert.equal(state.frame_id, state.screenshot.frame_id);
  assert.match(state.text, /^state_id: /u);

  await producer.dispatch(
    "left_click",
    {
      target: { type: "coordinate", x: 5, y: 6, frame_id: state.frame_id },
      app_ref: appRef(),
      strategy: "event",
    },
    context(),
  );
  const rawClick = fixture.log.find(([name]) => name === "input.click");
  assert.deepEqual(rawClick[1], [15, 26]);
});

test("screenshot failure preserves the accessibility tree and clears coordinate actionability", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  await observe(producer, "session-a", { include_screenshot: true });
  fixture.screenshotFails = true;
  const state = await observe(producer, "session-a", { include_screenshot: true });
  assert.equal(state.elements.length, 5);
  assert.equal(state.screenshot, undefined);
  assert.match(state.non_actionable_reason, /^screenshot_unavailable:/u);
  await expectCode(
    producer.dispatch(
      "left_click",
      { target: [1, 1], app_ref: appRef(), strategy: "event" },
      context(),
    ),
    "STALE_STATE",
  );
});

test("keeps an actionable screenshot when a custom surface cannot expose its child tree", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  fixture.window.children = async () => {
    throw new Error("custom renderer has no UIA child projection");
  };

  const degraded = await observe(producer, "session-a", { include_screenshot: true });
  assert.equal(degraded.elements.length, 1);
  assert.equal(degraded.tree_unavailable_reason, "accessibility_tree_unavailable");
  assert.equal(degraded.screenshot.mime_type, "image/png");
  assert.match(degraded.text, /tree_unavailable_reason: accessibility_tree_unavailable/u);

  await producer.dispatch(
    "left_click",
    {
      target: { type: "coordinate", x: 5, y: 6, frame_id: degraded.frame_id },
      app_ref: appRef(),
      strategy: "event",
    },
    context(),
  );
  assert.ok(fixture.log.some(([name]) => name === "input.click"));
  await expectCode(
    producer.dispatch("left_click", { target: 1, app_ref: appRef(), strategy: "a11y" }, context()),
    "ELEMENT_UNAVAILABLE",
  );

  const backend = createHelperBackend({ capability: "fixture", generation: 1, producer });
  await assert.rejects(
    backend.execute({
      method: "get_app_state",
      input: { app_ref: appRef(), disable_diffing: true },
      context: context("session-tree-only"),
    }),
    {
      code: "element_unavailable",
      possiblySent: false,
      details: { reason: "accessibility_tree_unavailable", app_ref: appRef() },
    },
  );

  fixture.window.children = async () => fixture.window._children;
  const healthy = await producer.dispatch(
    "get_app_state",
    { app_ref: appRef(), tree_shown_to_model: true },
    context(),
  );
  assert.equal(healthy.mode, "full");
});

test("does not downgrade a broken tree without an actionable screenshot mapping", async () => {
  const fixture = createFixture();
  fixture.window.children = async () => {
    throw new Error("custom renderer has no UIA child projection");
  };
  fixture.module.screenshot = async () => ({
    width: 200,
    height: 100,
    mappingAvailable: false,
    toPng() {
      return Buffer.from("mock-png");
    },
  });
  const producer = fixture.createProducer();

  await expectCode(
    producer.dispatch(
      "get_app_state",
      { app_ref: appRef(), include_screenshot: true, disable_diffing: true },
      context(),
    ),
    "STRUCTURED_STATE_UNAVAILABLE",
  );

  fixture.module.screenshot = async () => {
    throw namedError("PermissionDeniedError", "screen access denied");
  };
  await expectCode(
    observe(producer, "session-a", { include_screenshot: true }),
    "PERMISSION_DENIED",
  );
});

test("returns null instead of fabricating a window id and refuses unverifiable handles", async () => {
  const fixture = createFixture();
  fixture.window.stableId = null;
  delete fixture.window.raw.window_id;
  const producer = fixture.createProducer();
  const state = await producer.dispatch(
    "get_app_state",
    { app_ref: { pid: 42 }, disable_diffing: true },
    context(),
  );
  assert.equal(state.window.window_id, null);
  assert.equal(state.elements.length, 5);
  await expectCode(
    producer.dispatch("left_click", { target: 1, app_ref: { pid: 42 } }, context()),
    "STALE_STATE",
  );
});

test("projects a native HWND encoded in xa11y stableId", async () => {
  const fixture = createFixture();
  fixture.window.stableId = "hwnd:0x2a";
  delete fixture.window.raw.window_id;
  const producer = fixture.createProducer();

  const state = await producer.dispatch(
    "get_app_state",
    { app_ref: { pid: 42 }, disable_diffing: true },
    context(),
  );
  assert.equal(state.window.window_id, 42);
  await producer.dispatch(
    "left_click",
    { target: 1, app_ref: { pid: 42, window_id: 42 } },
    context(),
  );
});

test("dispatches semantic element actions without replaying them as input events", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  await observe(producer, "session-a", { include_screenshot: true });

  await producer.dispatch("left_click", { target: 1, app_ref: appRef() }, context());
  await producer.dispatch(
    "scroll",
    { target: 4, scroll_direction: "down", scroll_amount: 2, app_ref: appRef() },
    context(),
  );
  await producer.dispatch("type", { target: 3, text: "!", app_ref: appRef() }, context());
  await producer.dispatch(
    "set_value",
    { target: 3, value: "updated", app_ref: appRef(), return_state: "full" },
    context(),
  );
  await producer.dispatch(
    "select_text",
    { target: 3, text_range: [1, 2], app_ref: appRef() },
    context(),
  );
  await producer.dispatch(
    "perform_action",
    { target: 1, action: "show_menu", app_ref: appRef() },
    context(),
  );

  assert.deepEqual(
    fixture.log.filter(([name]) => name.startsWith("element.")),
    [
      ["element.press", "button"],
      ["element.performAction", "scroller", "scroll_down"],
      ["element.performAction", "scroller", "scroll_down"],
      ["element.typeText", "field", "!"],
      ["element.setValue", "field", "updated"],
      ["element.selectText", "field", 1, 3],
      ["element.performAction", "button", "show_menu"],
    ],
  );
  assert.equal(
    fixture.log.some(([name]) => name.startsWith("input.")),
    false,
  );
});

test("uses xa11y inputSim for drag, raw click, key and event typing", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  await observe(producer, "session-a", { include_screenshot: true });

  await producer.dispatch(
    "left_click",
    {
      target: 1,
      mouse_button: "right",
      click_count: 2,
      modifiers: "shift",
      strategy: "event",
      app_ref: appRef(),
    },
    context(),
  );
  await producer.dispatch(
    "left_click_drag",
    { from_target: 1, to: 3, modifiers: "ctrl", app_ref: appRef() },
    context(),
  );
  await producer.dispatch(
    "type",
    { target: [5, 6], text: "raw", strategy: "event", app_ref: appRef() },
    context(),
  );
  await producer.dispatch("key", { text: "ctrl+a", repeat: 2, app_ref: appRef() }, context());

  assert.deepEqual(fixture.log.filter(([name]) => name.startsWith("input.")).slice(0, 9), [
    ["input.keyDown", "Shift"],
    ["input.click", fixture.button, { button: "right", count: 2, held: [] }],
    ["input.keyUp", "Shift"],
    ["input.moveTo", fixture.button],
    ["input.keyDown", "Ctrl"],
    ["input.mouseDown", "left"],
    ["input.moveTo", fixture.field],
    ["input.mouseUp", "left"],
    ["input.keyUp", "Ctrl"],
  ]);
  assert.ok(fixture.log.some((entry) => entry[0] === "input.click" && entry[1][0] === 15));
  assert.ok(fixture.log.some((entry) => entry[0] === "input.typeText" && entry[1] === "raw"));
  assert.deepEqual(
    fixture.log.filter(([name]) => name.startsWith("input.")).slice(-8),
    Array.from({ length: 2 }, () => [
      ["input.keyDown", "Ctrl"],
      ["input.keyDown", "a"],
      ["input.keyUp", "a"],
      ["input.keyUp", "Ctrl"],
    ]).flat(),
  );
});

for (const platform of ["darwin", "win32", "linux"]) {
  for (const target of [[10, 45], 3, undefined]) {
    test(`${platform}: event type stops on focus loss at ${target ?? "initialization"}`, async () => {
      const f = createFixture();
      const producer = f.createProducer({ platform });
      const backend = createHelperBackend({ capability: "fixture", generation: 1, producer });
      await observe(producer, "session-a", { include_screenshot: true });
      const loseFocus = async () => {
        f.log.push(["focus_lost"]);
        f.app.isForeground = false;
        f.window.active = false;
        return f.input;
      };
      if (target === undefined) f.module.inputSim = loseFocus;
      else if (target === 3) f.field.focus = loseFocus;
      else f.input.click = loseFocus;
      await assert.rejects(
        backend.execute({
          method: "type",
          input: { app_ref: appRef(), target, strategy: "event", text: "fixture" },
          context: context(),
        }),
        { code: "foreground_required", possiblySent: target !== undefined, retryable: false },
      );
      assert.deepEqual(f.log, [["focus_lost"]]);
      await backend.dispose();
    });
  }

  test(`${platform}: tree overflow invalidates old coordinates and indexes only in its session`, async () => {
    const f = createFixture();
    const producer = f.createProducer({ platform, maxElements: 5 });
    const shot = () =>
      observe(producer, "session-a", { include_screenshot: true, disable_diffing: false });
    const first = await shot();
    const other = await observe(producer, "session-b", { include_screenshot: true });
    const click = (state, session = "session-a") =>
      producer.dispatch(
        "left_click",
        { app_ref: appRef(), target: { type: "coordinate", x: 2, y: 3, frame_id: state.frame_id } },
        context(session),
      );
    f.window._children.push(f.button);
    await expectCode(shot(), "STRUCTURED_STATE_UNAVAILABLE");
    await assert.rejects(click(first), { code: "ELEMENT_UNAVAILABLE", actionSent: false });
    await assert.rejects(
      producer.dispatch(
        "set_value",
        { app_ref: appRef(), target: 3, value: "unexpected" },
        context(),
      ),
      { code: "ELEMENT_UNAVAILABLE", actionSent: false },
    );
    assert.deepEqual(f.log, []);
    f.window._children.pop();
    await click(other, "session-b");
    const fresh = await shot();
    assert.equal(fresh.mode, "full");
    await expectCode(click(first), "STALE_STATE");
    await click(fresh);
    assert.equal(f.log.length, 2);
    await producer.dispose();
  });
}

for (const target of [[10, 45], 3]) {
  test(`event typing rejects conflicting editable focus in the same window at ${target}`, async () => {
    const f = createFixture();
    const producer = f.createProducer();
    await observe(producer, "session-a", { include_screenshot: true });
    const redirect = async () => {
      f.field.focused = false;
      f.window._children.push(
        new MockElement(
          { role: "text_field", stableId: "other", editable: true, focused: true },
          f.log,
        ),
      );
    };
    f.input.click = redirect;
    f.field.focus = redirect;
    await assert.rejects(
      producer.dispatch(
        "type",
        { target, app_ref: appRef(), text: "fixture", strategy: "event" },
        context(),
      ),
      { code: "FOREGROUND_REQUIRED", actionSent: true },
    );
    assert.deepEqual(f.log, []);
    await producer.dispose();
  });
}

test("UIA reports keyboard focus on a container and its child, which is not a conflict", async () => {
  const f = createFixture();
  f.window._children = [
    new MockElement({ role: "group", focused: true, children: [f.field] }, f.log),
  ];
  const producer = f.createProducer();
  await observe(producer);
  await producer.dispatch(
    "type",
    { app_ref: appRef(), target: 2, strategy: "event", text: "fixture" },
    context(),
  );
  assert.deepEqual(f.log, [
    ["element.focus", "field"],
    ["input.typeText", "fixture"],
  ]);
  await producer.dispose();
});

test("renewed UIA handles with no stable IDs reject a different focused field", async () => {
  const f = createFixture();
  f.field.stableId = null;
  f.field.focus = async () => {
    f.window._children = [
      new MockElement({ ...f.field, focused: false }, f.log),
      new MockElement(
        { ...f.field, focused: true, bounds: { x: 20, y: 10, width: 120, height: 30 } },
        f.log,
      ),
    ];
  };
  const producer = f.createProducer();
  await observe(producer);
  await assert.rejects(
    producer.dispatch(
      "type",
      { target: 3, app_ref: appRef(), text: "fixture", strategy: "event" },
      context(),
    ),
    { code: "FOREGROUND_REQUIRED", actionSent: true },
  );
  assert.deepEqual(f.log, []);
  await producer.dispose();
});

test("a focused sibling remains a conflict when the original live field has no stable ID", async () => {
  const f = createFixture();
  f.field.stableId = null;
  f.field.focus = async () => {
    f.field.focused = false;
    f.button.focused = true;
  };
  const producer = f.createProducer();
  await observe(producer);
  await assert.rejects(
    producer.dispatch(
      "type",
      { target: 3, app_ref: appRef(), text: "fixture", strategy: "event" },
      context(),
    ),
    { code: "FOREGROUND_REQUIRED", actionSent: true },
  );
  assert.deepEqual(f.log, []);
  await producer.dispose();
});

test("the default node cap counts the window and a failed silent rebind cannot reuse an old frame", async () => {
  const f = createFixture();
  const producer = f.createProducer();
  f.window._children = Array(9999).fill(f.field);
  const first = await observe(producer, "session-a", { include_screenshot: true });
  assert.equal(first.elements.length, 10000);
  f.window._children.push(f.field);
  await expectCode(
    observe(producer, "session-a", { tree_shown_to_model: false }),
    "STRUCTURED_STATE_UNAVAILABLE",
  );
  await expectCode(
    producer.dispatch("left_click", { target: [2, 3], app_ref: appRef() }, context()),
    "ELEMENT_UNAVAILABLE",
  );
  assert.deepEqual(f.log, []);
  await producer.dispose();
});

for (const end of ["newer", "failure", "closed"]) {
  test(`a delayed capture cannot replace or invalidate its successor: ${end}`, async () => {
    const f = createFixture();
    const producer = f.createProducer({ maxElements: 5 });
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    const children = f.window.children;
    f.window.children = async () => {
      started.resolve();
      return pending.promise;
    };
    const shot = () => observe(producer, "session-a", { include_screenshot: true });
    const delayed = shot();
    await started.promise;
    f.window.children = children;
    if (end === "closed") await producer.closeSession(context());
    const newer = end === "closed" ? undefined : await shot();
    pending.resolve(end === "failure" ? [...f.window._children, f.field] : f.window._children);
    await assert.rejects(delayed, (error) =>
      ["STRUCTURED_STATE_UNAVAILABLE", "STALE_STATE"].includes(error.code),
    );
    const click = producer.dispatch(
      "left_click",
      { target: { type: "coordinate", x: 5, y: 6, frame_id: newer?.frame_id }, app_ref: appRef() },
      context(),
    );
    if (!newer) await expectCode(click, "ELEMENT_UNAVAILABLE");
    else assert.equal((await click).action_sent, true);
    await producer.dispose();
  });
}

test("foreground-only diagnostics never reactivate a background window", async () => {
  const f = createFixture();
  const producer = f.createProducer();
  const backend = createHelperBackend({ capability: "fixture", generation: 1, producer });
  await observe(producer);
  f.app.isForeground = false;
  f.window.active = false;
  f.window.focus = async () => {
    f.log.push(["unexpected_focus"]);
    f.app.isForeground = true;
    f.window.active = true;
  };
  for (const [method, input] of [
    ["key", { text: "ArrowLeft" }],
    ["left_click", { target: 3, strategy: "event" }],
    ["type", { target: 3, strategy: "event", text: "fixture" }],
  ]) {
    await assert.rejects(
      backend.execute({
        method,
        input: { ...input, app_ref: appRef() },
        context: { ...context(), requireForeground: true },
      }),
      { code: "foreground_required", possiblySent: false },
    );
  }
  await expectCode(
    producer.dispatch(
      "key",
      { app_ref: appRef(), text: "x" },
      { ...context(), requireForeground: "true" },
    ),
    "INVALID_REQUEST",
  );
  assert.deepEqual(f.log, []);
  await backend.dispose();
});

for (const method of ["left_click", "type", "key"]) {
  test(`diagnostic ${method} rechecks focus after initializing the simulator`, async () => {
    const f = createFixture();
    f.module.inputSim = async () => {
      f.window.active = false;
      return f.input;
    };
    const producer = f.createProducer();
    await observe(producer);
    const input = { app_ref: appRef(), strategy: "event" };
    if (method !== "key") input.target = 3;
    if (method !== "left_click") input.text = "x";
    await assert.rejects(
      producer.dispatch(method, input, { ...context(), requireForeground: true }),
      { code: "FOREGROUND_REQUIRED", actionSent: false },
    );
    assert.deepEqual(f.log, []);
    await producer.dispose();
  });
}

test("a stale observation timeout cannot remove a newer snapshot or another window", async () => {
  const f = createFixture();
  const second = new MockElement(
    { role: "window", stableId: "8", active: true, raw: { window_id: 8 }, children: [f.button] },
    f.log,
  );
  f.app._windows.push(second);
  const producer = f.createProducer();
  const other = appRef({ window_id: 8 });
  await observe(producer, "session-a", { app_ref: other });
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const children = f.window.children;
  f.window.children = async () => {
    started.resolve();
    return pending.promise;
  };
  const controller = new AbortController();
  const delayed = producer.dispatch("get_app_state", { app_ref: appRef() }, context(), {
    signal: controller.signal,
  });
  await started.promise;
  f.window.children = children;
  await observe(producer);
  controller.abort(new DOMException("fixture", "TimeoutError"));
  pending.resolve([]);
  await expectCode(delayed, "TIMEOUT");
  for (const ref of [appRef(), other]) {
    await producer.dispatch("left_click", { app_ref: ref, target: 1 }, context());
  }
  assert.equal(f.log.length, 2);
  await producer.dispose();
});

for (const platform of ["win32", "linux", "darwin"]) {
  test(`${platform}: mixed DPI maps negative desktop coordinates and rejects an unmappable pixel`, async () => {
    const f = createFixture();
    f.window.bounds = { x: -200, y: -20, width: 320, height: 100 };
    f.module.screenshot = async () => ({
      mappingAvailable: true,
      width: 520,
      height: 200,
      scale: 2,
      imageToDesktop(x, y) {
        if (x === 511) throw new Error("display gap");
        if (x === 512) return [120, 0];
        return [x < 400 ? x / 2 - 200 : x - 400, y / 2 - 20];
      },
      toPng: () => Buffer.from("fixture"),
    });
    const producer = f.createProducer({ platform });
    const state = await observe(producer, "session-a", { include_screenshot: true });
    const click = (x) =>
      producer.dispatch(
        "left_click",
        {
          app_ref: appRef(),
          target: { type: "coordinate", x, y: 10, frame_id: state.frame_id },
        },
        context(),
      );
    await click(20);
    await click(450);
    for (const x of [511, 512]) {
      await assert.rejects(click(x), {
        code: "STALE_STATE",
        actionSent: false,
        retry: "reobserve",
      });
    }
    assert.deepEqual(
      f.log.map(([, target]) => target),
      [
        [-190, -15],
        [50, -15],
      ],
    );
    await producer.dispose();
  });

  test(`${platform}: a rebuilt native window cannot reuse a stable ID from a previous frame`, async () => {
    const f = createFixture();
    const producer = f.createProducer({ platform });
    const state = await observe(producer, "session-a", { include_screenshot: true });
    f.window.raw = { window_id: 8 };
    await assert.rejects(
      producer.dispatch(
        "left_click",
        {
          app_ref: { pid: 42 },
          target: { type: "coordinate", x: 5, y: 5, frame_id: state.frame_id },
        },
        context(),
      ),
      { code: "STALE_STATE", actionSent: false },
    );
    assert.deepEqual(f.log, []);
    await producer.dispose();
  });
}

for (const method of ["left_click", "type", "scroll", "left_click_drag"]) {
  test(`a DPI resize during smooth movement stops ${method} before button down`, async () => {
    const f = createFixture();
    const producer = f.createProducer({ motionProfile: "smooth", motionDurationMs: 20 });
    await observe(producer, "session-a", { include_screenshot: true });
    await producer.dispatch("left_click", { app_ref: appRef(), target: [0, 0] }, context());
    f.log.length = 0;
    f.input.moveTo = async () => {
      f.window.bounds.width = 300;
    };
    const target = [180, 70];
    const input =
      method === "left_click_drag"
        ? { from_target: target, to: [10, 20] }
        : method === "type"
          ? { target, text: "fixture" }
          : method === "scroll"
            ? { target, scroll_direction: "down", scroll_amount: 1 }
            : { target };
    await assert.rejects(producer.dispatch(method, { ...input, app_ref: appRef() }, context()), {
      code: "STALE_STATE",
      actionSent: true,
      retry: "reobserve",
    });
    assert.deepEqual(
      f.log.filter(([name]) => name !== "delay"),
      [],
    );
    await producer.dispose();
  });
}

for (const method of ["key", "left_click_drag"]) {
  test(`losing focus after a modifier prevents the final ${method} and releases the modifier`, async () => {
    const f = createFixture();
    const producer = f.createProducer({ motionProfile: "smooth" });
    await observe(producer, "session-a", { include_screenshot: true });
    f.input.keyDown = async (key) => {
      f.log.push(["input.keyDown", key]);
      f.window.active = false;
    };
    const input =
      method === "key"
        ? { text: "Ctrl+A", hold_seconds: 1 }
        : { from_target: [5, 6], to: [100, 80], modifiers: "Ctrl" };
    await assert.rejects(producer.dispatch(method, { app_ref: appRef(), ...input }, context()), {
      code: "FOREGROUND_REQUIRED",
      actionSent: true,
    });
    assert.deepEqual(
      f.log.filter(([name]) => name !== "input.moveTo"),
      [
        ["input.keyDown", "Ctrl"],
        ["input.keyUp", "Ctrl"],
      ],
    );
    await producer.dispose();
  });
}

test("tree deltas include flags, arrays and moves without treating a renumbering as a change", async () => {
  const f = createFixture();
  const producer = f.createProducer();
  const read = () => observe(producer, "session-a", { disable_diffing: false });
  await read();
  f.button.actions.reverse();
  assert.equal((await read()).changes.updated_count, 0);
  f.button.actions.push("focus");
  f.field.bounds.width = 80;
  f.scroller.selected = true;
  f.button._children = [];
  const result = await read();
  assert.deepEqual(
    result.changes.updated.map((row) => row.stable_id),
    ["button", "field", "scroller"],
  );
  assert.deepEqual(result.changes.removed, [{ index: 2, stable_id: "label" }]);
  f.button._children = [new MockElement({ role: "text", stableId: "other" }, f.log)];
  const next = await read();
  assert.equal(next.changes.added_count, 1);
  assert.equal(next.changes.updated_count, 0);
  await producer.dispose();
});

test("smooth motion profile drives bounded paths between known coordinate targets", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer({
    motionProfile: "smooth",
    motionDurationMs: 40,
    motionSegmentPixels: 20,
    motionMaxSegments: 8,
  });
  await observe(producer, "session-a", { include_screenshot: true });

  await producer.dispatch(
    "left_click",
    { target: [10, 10], strategy: "event", app_ref: appRef() },
    context(),
  );
  assert.equal(
    fixture.log.some(([name]) => name === "input.moveTo"),
    false,
  );

  await producer.dispatch(
    "left_click",
    { target: [190, 80], strategy: "event", app_ref: appRef() },
    context(),
  );
  const moves = fixture.log.filter(([name]) => name === "input.moveTo");
  assert.ok(moves.length >= 2 && moves.length <= 8);
  assert.deepEqual(moves.at(-1), ["input.moveTo", [200, 100]]);
  assert.equal(fixture.log.filter(([name]) => name === "delay").length, moves.length - 1);
});

test("smooth coordinate drag releases mouse and modifiers when motion fails", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer({
    motionProfile: "smooth",
    motionDurationMs: 40,
    motionSegmentPixels: 20,
    motionMaxSegments: 8,
  });
  await observe(producer, "session-a", { include_screenshot: true });
  fixture.input.moveTo = async (target) => {
    fixture.log.push(["input.moveTo", target]);
    if (target[0] > 10) throw namedError("PlatformError", "move failed");
  };

  await assert.rejects(
    producer.dispatch(
      "left_click_drag",
      { from_target: [0, 0], to: [190, 80], modifiers: "ctrl", app_ref: appRef() },
      context(),
    ),
    (error) => error?.code === "INTERNAL",
  );

  assert.equal(
    fixture.log.some(([name]) => name === "input.drag"),
    false,
  );
  assert.ok(fixture.log.some(([name]) => name === "input.mouseDown"));
  assert.ok(fixture.log.some(([name]) => name === "input.mouseUp"));
  assert.ok(fixture.log.some(([name]) => name === "input.keyDown"));
  assert.ok(fixture.log.some(([name]) => name === "input.keyUp"));
});

test("rejects an unknown motion profile before loading xa11y", () => {
  const fixture = createFixture();
  assert.throws(
    () => fixture.createProducer({ motionProfile: "human-ish" }),
    (error) => error?.code === "INVALID_REQUEST",
  );
  assert.equal(fixture.loadCount, 0);
});

test("releases pressed modifiers when a held key chord fails midway", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  fixture.input.keyDown = async (key) => {
    fixture.log.push(["input.keyDown", key]);
    if (key === "a") throw namedError("PlatformError", "key down failed");
  };

  await assert.rejects(
    producer.dispatch("key", { text: "ctrl+a", hold_seconds: 0.1, app_ref: appRef() }, context()),
    (error) => {
      assert.equal(error.code, "INTERNAL");
      assert.equal(error.actionSent, true);
      return true;
    },
  );
  assert.deepEqual(
    fixture.log.filter(([name]) => name === "input.keyDown" || name === "input.keyUp"),
    [
      ["input.keyDown", "Ctrl"],
      ["input.keyDown", "a"],
      ["input.keyUp", "a"],
      ["input.keyUp", "Ctrl"],
    ],
  );
});

test("injects clipboard, access and stop seams without inventing xa11y APIs", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();

  assert.deepEqual(
    await producer.dispatch("request_access", { capabilities: ["accessibility"] }, context()),
    { ready: true, accessibility: "granted", screenRecording: "granted" },
  );
  assert.equal(fixture.loadCount, 0);
  await observe(producer);
  await producer.dispatch("paste", { text: "hello", format: "md", app_ref: appRef() }, context());
  assert.equal(fixture.pasteCalls[0].text, "hello");
  assert.equal(fixture.pasteCalls[0].format, "md");

  assert.deepEqual(
    await producer.dispatch("stop_computer_control", { reason: "done" }, context()),
    { stopped: true },
  );
  assert.equal(fixture.stopCalls[0].reason, "done");
  await expectCode(
    producer.dispatch("left_click", { target: 1, app_ref: appRef() }, context()),
    "ELEMENT_UNAVAILABLE",
  );
});

test("keeps snapshots session-scoped and fails closed for stale windows and elements", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  await observe(producer, "session-a");

  await expectCode(
    producer.dispatch("left_click", { target: 1, app_ref: appRef() }, context("session-b")),
    "ELEMENT_UNAVAILABLE",
  );
  fixture.window.stableId = "8";
  fixture.window.raw.window_id = 8;
  await expectCode(
    producer.dispatch("left_click", { target: 1, app_ref: { pid: 42 } }, context("session-a")),
    "STALE_STATE",
  );

  fixture.window.stableId = "7";
  fixture.window.raw.window_id = 7;
  await observe(producer, "session-a");
  fixture.button._staleAction = "press";
  await assert.rejects(
    producer.dispatch("left_click", { target: 1, app_ref: appRef() }, context("session-a")),
    (error) => {
      assert.equal(error.code, "ELEMENT_UNAVAILABLE");
      assert.equal(error.actionSent, false);
      return true;
    },
  );
});

for (const platform of ["win32", "darwin", "linux"]) {
  test(`${platform}: a silent rebind cannot authorize a new element at a previously visible index`, async () => {
    const fixture = createFixture();
    const producer = fixture.createProducer({ platform });
    const clickFirst = () =>
      producer.dispatch("left_click", { target: 1, app_ref: appRef() }, context());
    const silentRebind = () => observe(producer, "session-a", { tree_shown_to_model: false });

    await silentRebind();
    await expectCode(clickFirst(), "ELEMENT_UNAVAILABLE");
    await observe(producer);
    await silentRebind();
    await clickFirst();
    const preferences = new MockElement(
      { role: "button", name: "Preferences", stableId: "preferences", actions: ["press"] },
      fixture.log,
    );
    fixture.window._children.unshift(preferences);
    await silentRebind();
    await assert.rejects(clickFirst(), {
      code: "ELEMENT_UNAVAILABLE",
      actionSent: false,
      retry: "reobserve",
    });
    assert.deepEqual(fixture.log, [["element.press", "button"]]);
    await observe(producer);
    await clickFirst();
    assert.deepEqual(fixture.log.at(-1), ["element.press", "preferences"]);
  });

  test(`${platform}: a renewed native handle requires a unique stable identity across silent observations`, async () => {
    const fixture = createFixture();
    const producer = fixture.createProducer({ platform });
    await observe(producer);
    const replacement = new MockElement(
      {
        role: "button",
        name: "Submit",
        actions: ["press"],
        stableId: "button",
      },
      fixture.log,
    );
    fixture.window._children[0] = replacement;
    const refreshAndClick = async () => {
      await observe(producer, "session-a", { tree_shown_to_model: false });
      await producer.dispatch("left_click", { target: 1, app_ref: appRef() }, context());
    };
    await refreshAndClick();
    fixture.scroller.stableId = "button";
    await assert.rejects(refreshAndClick(), { code: "ELEMENT_UNAVAILABLE", actionSent: false });
    fixture.scroller.stableId = "scroller";
    replacement.stableId = null;
    await assert.rejects(refreshAndClick(), { code: "ELEMENT_UNAVAILABLE", actionSent: false });
    assert.deepEqual(fixture.log, [["element.press", "button"]]);
  });

  test(`${platform}: coordinate inputs require the geometry of the captured frame after a silent rebind`, async () => {
    const fixture = createFixture();
    const producer = fixture.createProducer({ platform });
    const screenshot = () => observe(producer, "session-a", { include_screenshot: true });
    const original = await screenshot();
    const target = { type: "coordinate", x: 5, y: 6, frame_id: original.frame_id };
    const dispatch = (method, args) =>
      producer.dispatch(method, { app_ref: appRef(), ...args }, context());
    for (const changed of [
      { ...fixture.window.bounds, x: 400 },
      { ...fixture.window.bounds, width: 350 },
      null,
    ]) {
      fixture.window.bounds = changed;
      await observe(producer, "session-a", { tree_shown_to_model: false });
      for (const [method, args] of [
        ["left_click", { target }],
        ["left_click_drag", { from_target: 1, to: target }],
        ["left_click_drag", { from_target: target, to: 1 }],
        ["scroll", { target, scroll_direction: "down", scroll_amount: 1 }],
        ["type", { target, text: "fixture" }],
      ]) {
        await assert.rejects(dispatch(method, args), {
          code: "STALE_STATE",
          actionSent: false,
          retry: "reobserve",
        });
      }
    }
    assert.deepEqual(fixture.log, []);
    fixture.window.bounds = { x: 10, y: 20, width: 300, height: 100 };
    const fresh = await screenshot();
    await dispatch("left_click", { target: { ...target, frame_id: fresh.frame_id } });
    assert.equal(fixture.log.filter(([kind]) => kind === "input.click").length, 1);
  });
}

test("only model-visible observations become incremental baselines", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  const hidden = await observe(producer, "session-a", { tree_shown_to_model: false });
  fixture.field.value = "first change";
  const firstVisible = await producer.dispatch(
    "get_app_state",
    { app_ref: appRef(), tree_shown_to_model: true },
    context(),
  );
  assert.equal(hidden.mode, "full");
  assert.equal(firstVisible.mode, "full");

  fixture.field.value = "second change";
  const incremental = await producer.dispatch("get_app_state", { app_ref: appRef() }, context());
  assert.equal(incremental.mode, "incremental");
  assert.equal(incremental.base_state_id, firstVisible.state_id);
  assert.equal(incremental.changes.updated_count, 1);
  assert.equal(incremental.elements.length, 5);

  const forced = await observe(producer);
  assert.equal(forced.mode, "full");
  assert.equal(forced.base_state_id, null);
});

test("closeSession and dispose are isolated and idempotent", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  await observe(producer, "session-a");
  await observe(producer, "session-b");
  await producer.closeSession(context("session-a"));
  await producer.dispatch("left_click", { target: 1, app_ref: appRef() }, context("session-b"));
  await expectCode(
    producer.dispatch("left_click", { target: 1, app_ref: appRef() }, context("session-a")),
    "ELEMENT_UNAVAILABLE",
  );
  await producer.dispose();
  await producer.dispose();
  await expectCode(producer.dispatch("list_apps", {}, context("session-b")), "CONTROL_STOPPED");
});

test("verified stop interrupts a hold and removes queued input without crossing sessions", async () => {
  const fixture = createFixture();
  const waiting = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const producer = fixture.createProducer({
    delay: () => {
      waiting.resolve();
      return finish.promise;
    },
  });
  const backend = createHelperBackend({ capability: "fixture", generation: 1, producer });
  const key = {
    method: "key",
    input: { text: "ctrl+a", app_ref: appRef(), hold_seconds: 6, repeat: 2 },
    context: context(),
  };
  const first = backend
    .execute({ ...key, deadlineAtMs: Date.now() + 17000 })
    .catch((error) => error);
  const queued = backend
    .execute({ ...key, input: { text: "x", app_ref: appRef() } })
    .catch((error) => error);
  const other = backend.execute({
    ...key,
    context: context("b"),
    input: { text: "b", app_ref: appRef() },
  });
  await waiting.promise;
  const stop = backend.execute({ method: "stop_computer_control", input: {}, context: context() });
  await new Promise((resolve) => setImmediate(resolve));
  const released = fixture.log.filter(([name]) => name === "input.keyUp");
  finish.resolve();
  await Promise.all([stop, other]);
  assert.deepEqual(released, [
    ["input.keyUp", "a"],
    ["input.keyUp", "Ctrl"],
  ]);
  assert.equal((await first).possiblySent, true);
  assert.equal((await queued).possiblySent, false);
  assert.deepEqual(
    fixture.log.filter(([name]) => name === "input.press"),
    [["input.press", "b"]],
  );
  assert.equal(fixture.log.filter(([name]) => name === "input.keyDown").length, 2);
  assert.equal(fixture.stopCalls.length, 1);
  await backend.dispose();
});

test("aborted smooth drag releases mouse and modifiers before another step", async () => {
  const fixture = createFixture();
  const abort = new AbortController();
  const producer = fixture.createProducer({
    motionProfile: "smooth",
    motionDurationMs: 100,
    motionSegmentPixels: 20,
    delay: async () => abort.abort(),
  });
  await observe(producer, "session-a", { include_screenshot: true });
  await assert.rejects(
    producer.dispatch(
      "left_click_drag",
      { from_target: [0, 0], to: [190, 80], modifiers: "ctrl", app_ref: appRef() },
      context(),
      { signal: abort.signal },
    ),
    { code: "CONTROL_STOPPED", actionSent: true },
  );
  assert.equal(fixture.log.filter(([name]) => name === "input.moveTo").length, 2);
  assert.deepEqual(fixture.log.slice(-2), [
    ["input.mouseUp", "left"],
    ["input.keyUp", "Ctrl"],
  ]);
});

test("a repeated key stops on loss of focus without refocusing or retrying", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer({
    delay: async () => {
      fixture.window.active = false;
      fixture.app.isForeground = false;
    },
  });
  await assert.rejects(
    producer.dispatch(
      "key",
      { app_ref: appRef(), text: "a", repeat: 2, hold_seconds: 1 },
      context(),
    ),
    { code: "FOREGROUND_REQUIRED", actionSent: true },
  );
  assert.deepEqual(fixture.log, [
    ["input.keyDown", "a"],
    ["input.keyUp", "a"],
  ]);
});

test("rejects aggregate hold over one minute and expired dispatch before native input", async () => {
  const fixture = createFixture();
  const producer = fixture.createProducer();
  const input = { app_ref: appRef(), text: "a", repeat: 2, hold_seconds: 31 };
  await expectCode(producer.dispatch("key", input, context()), "INVALID_REQUEST");
  const backend = createHelperBackend({ capability: "fixture", generation: 1, producer });
  await assert.rejects(
    backend.execute({
      method: "key",
      input: { ...input, hold_seconds: 0 },
      context: context(),
      deadlineAtMs: Date.now() - 1,
    }),
    { code: "timeout", possiblySent: false },
  );
  assert.equal(fixture.loadCount, 0);
  await backend.dispose();
});

function pasteFixture(t, stage, format, target) {
  const f = createFixture();
  const events = [];
  const controller = new AbortController();
  const swap = () => {
    f.field.focused = false;
    f.window._children.push(
      new MockElement(
        {
          role: "text_field",
          stableId: "other",
          editable: true,
          focused: true,
          value: "other",
        },
        f.log,
      ),
    );
  };
  const paste = createPasteAdapter(
    {
      inputSim: async () => {
        if (stage === "background") f.window.active = false;
        if (stage === "init-switch") swap();
        if (stage === "cancel") controller.abort();
        return {
          typeText: async () => {
            events.push("type");
          },
          chord: async () => {
            events.push("chord");
            if (stage === "post-switch") swap();
            else if (stage === "post-cancel") controller.abort();
            else f.field.value = "changed";
          },
          dispose: async () => events.push("dispose"),
        };
      },
    },
    {
      desktop: {
        async acquire() {
          events.push("acquire");
          return {
            async verify() {
              if (stage === "verify-switch") swap();
              if (stage === "verify-cancel") controller.abort();
              return true;
            },
            release() {
              events.push("release");
            },
          };
        },
      },
    },
  );
  const producer = f.createProducer({ paste });
  const backend = createHelperBackend({ capability: "fixture", generation: 1, producer });
  t.after(() => backend.dispose());
  const execute = () =>
    backend.execute(
      {
        method: "paste",
        input: {
          app_ref: appRef(),
          text: "fixture",
          ...(target === undefined ? {} : { target }),
          format,
        },
        context: context(),
      },
      { connectionSignal: controller.signal },
    );
  return { f, events, execute, swap, producer };
}

for (const format of ["text", "html", "md"]) {
  for (const stage of ["background", "init-switch", "cancel"]) {
    test(`paste ${format} stops before dispatch on ${stage} during simulator setup`, async (t) => {
      const { events, execute } = pasteFixture(t, stage, format);
      await assert.rejects(execute(), {
        code: stage === "cancel" ? "controller_busy" : "foreground_required",
        possiblySent: false,
        retryable: false,
      });
      assert.deepEqual(events, ["dispose"]);
    });
  }
  for (const explicit of [false, true]) {
    test(`paste ${format} binds ${explicit ? "explicit" : "implicit"} focus without updating snapshots`, async (t) => {
      const { f, events, producer, execute } = pasteFixture(
        t,
        "normal",
        format,
        explicit ? { type: "element", index: 3 } : undefined,
      );
      await observe(producer);
      await execute();
      assert.deepEqual(
        events,
        format === "text" ? ["type", "dispose"] : ["acquire", "chord", "release", "dispose"],
      );
      assert.equal(f.ids, 1);
    });
  }
}

for (const stage of ["verify-switch", "verify-cancel", "post-switch", "post-cancel"]) {
  test(`rich paste restores its lease on ${stage} without confusing a new field's value with success`, async (t) => {
    const { events, execute } = pasteFixture(t, stage, "html");
    await assert.rejects(execute(), {
      possiblySent: stage.startsWith("post-"),
      retryable: false,
    });
    assert.deepEqual(
      events,
      stage.startsWith("post-")
        ? ["acquire", "chord", "release", "dispose"]
        : ["acquire", "release", "dispose"],
    );
  });
}

for (const stage of [
  "stale",
  "conflict",
  "missing",
  "ambiguous",
  "background",
  "unproven",
  "invalid",
]) {
  test(`explicit paste target refuses ${stage} before simulator initialization`, async (t) => {
    const target = stage === "invalid" ? [1, 2] : { type: "element", index: 3 };
    const { f, events, producer, execute, swap } = pasteFixture(t, "normal", "text", target);
    if (stage === "unproven") f.field.stableId = null;
    if (stage !== "stale") await observe(producer);
    if (stage === "unproven") f.window._children[1] = new MockElement(f.field, f.log);
    if (stage === "conflict") swap();
    if (stage === "background") f.window.active = false;
    if (stage === "missing") f.field.focused = false;
    if (stage === "ambiguous") f.button.focused = true;
    await assert.rejects(execute(), {
      code:
        stage === "invalid"
          ? "invalid_request"
          : stage === "stale"
            ? "element_unavailable"
            : "foreground_required",
      possiblySent: false,
    });
    assert.deepEqual(events, []);
    assert.deepEqual(f.log, []);
  });
}

test("explicit paste rejects an identity change on a reused control handle", async (t) => {
  const { f, producer, execute, events } = pasteFixture(t, "normal", "text", {
    type: "element",
    index: 3,
  });
  await observe(producer);
  f.field.stableId = "replacement";
  await assert.rejects(execute(), { code: "foreground_required", possiblySent: false });
  assert.deepEqual(events, []);
});

test("paste focus read has no snapshot side effects and preflight errors remain not sent", async () => {
  const fixture = createFixture();
  const { CuaHelperError } = await import("../../broker/broker-protocol.js");
  const producer = fixture.createProducer({
    paste: async ({ readFocus, checkActive }) => {
      assert.equal(await readFocus(), "abcd");
      await checkActive();
      throw new CuaHelperError("Unavailable", { code: "action_unavailable", possiblySent: false });
    },
  });
  await observe(producer, "session-a", { include_screenshot: true });
  const backend = createHelperBackend({ capability: "secret", generation: 3, producer });
  await assert.rejects(
    backend.execute({
      method: "paste",
      input: { app_ref: appRef(), text: "x", format: "html" },
      context: context(),
    }),
    { code: "action_unavailable", possiblySent: false },
  );
  assert.equal(fixture.ids, 2);
  await backend.dispose();
});

test(
  "disconnected request is interrupted; invalid stop and other workspaces cannot affect a held chord",
  { timeout: 3000 },
  async (t) => {
    const { callBrokerMethod, mintBrokerSocketPath } = await import("../../broker/broker.js");
    const { createHelperBrokerServer } = await import("../../../helper-entry.js");
    const fixture = createFixture();
    const held = Promise.withResolvers();
    const released = Promise.withResolvers();
    const gate = Promise.withResolvers();
    fixture.input.keyUp = async (key) => {
      fixture.log.push(["input.keyUp", key]);
      released.resolve();
    };
    const producer = fixture.createProducer({
      delay: () => {
        held.resolve();
        return gate.promise;
      },
    });
    const auth = { capability: "fixture", generation: 3 };
    const backend = createHelperBackend({ ...auth, producer });
    const socketPath = mintBrokerSocketPath();
    const server = await createHelperBrokerServer({ socketPath, backend });
    t.after(async () => {
      gate.resolve();
      await server.close();
      await backend.dispose();
    });
    const abort = new AbortController();
    const call = (method, input, owner = context(), extra = {}) =>
      callBrokerMethod({
        socketPath,
        ...auth,
        method: "execute",
        params: { method, input, context: owner, deadlineAtMs: Date.now() + 17000 },
        ...extra,
      });
    const key = call(
      "key",
      { text: "a", app_ref: appRef(), hold_seconds: 6, repeat: 2 },
      context(),
      { signal: abort.signal },
    ).catch((error) => error);
    await held.promise;
    await assert.rejects(call("stop_computer_control", {}, context(), { generation: 2 }), {
      code: "not_authorized",
    });
    await assert.rejects(call("stop_computer_control", { reason: 1 }), { code: "invalid_request" });
    await call("stop_computer_control", {}, { ...context(), workspaceKey: "other" });
    assert.deepEqual(fixture.log, [["input.keyDown", "a"]]);
    abort.abort();
    assert.equal((await key).possiblySent, true);
    await released.promise;
    await call("key", { text: "b", app_ref: appRef() });
    assert.deepEqual(fixture.log, [
      ["input.keyDown", "a"],
      ["input.keyUp", "a"],
      ["input.press", "b"],
    ]);
  },
);

test("capability probe requires authentication and skips screen capture", () => {
  const backend = createHelperBackend({
    producer: {},
    inputProbe: () => ({ keyboard: true }),
    permissionStatus: () => assert.fail("should not capture"),
  });
  assert.throws(() => backend.permission_status({ probeInput: true }, { anonymous: true }), {
    code: "not_authorized",
  });
  assert.deepEqual(backend.permission_status({ probeInput: true }, { anonymous: false }), {
    keyboard: true,
  });
});

test("a request deadline interrupts a held chord before the next repeat", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  const fixture = createFixture();
  const gate = Promise.withResolvers();
  const held = Promise.withResolvers();
  const producer = fixture.createProducer({
    delay: () => {
      held.resolve();
      return gate.promise;
    },
  });
  const backend = createHelperBackend({ capability: "fixture", generation: 2, producer });
  const pending = backend.execute({
    method: "key",
    input: { text: "x", repeat: 2, hold_seconds: 1, app_ref: appRef() },
    deadlineAtMs: Date.now() + 3000,
    context: context(),
  });
  await held.promise;
  t.mock.timers.tick(3000);
  await assert.rejects(pending, { code: "timeout", possiblySent: true, retryable: false });
  assert.deepEqual(fixture.log, [
    ["input.keyDown", "x"],
    ["input.keyUp", "x"],
  ]);
  gate.resolve();
  await backend.dispose();
});

test("closing a session stops launch readiness polling and a later queued action", async () => {
  const fixture = createFixture();
  fixture.apps = [];
  const gate = Promise.withResolvers();
  const polling = Promise.withResolvers();
  const producer = fixture.createProducer({
    launcher: { async launch() {} },
    delay: () => {
      polling.resolve();
      return gate.promise;
    },
  });
  const backend = createHelperBackend({ capability: "fixture", generation: 2, producer });
  const observe = backend
    .execute({ method: "get_app_state", input: { app_ref: { name: "Notes" } }, context: context() })
    .catch((error) => error);
  await polling.promise;
  const key = backend
    .execute({ method: "key", input: { text: "x", app_ref: appRef() }, context: context() })
    .catch((error) => error);
  const close = backend.close_session({ context: context() });
  let closed = false;
  close.then(() => {
    closed = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  fixture.apps = [fixture.app];
  gate.resolve();
  assert.equal(closed, true);
  assert.deepEqual(await close, { closed: true });
  assert.equal((await observe).code, "controller_busy");
  assert.equal((await key).possiblySent, false);
  assert.deepEqual(fixture.log, []);
  await backend.dispose();
});

test("stop during tree capture suppresses later traversal and screenshot", async () => {
  const fixture = createFixture();
  const subtree = Promise.withResolvers();
  const reading = Promise.withResolvers();
  let children = 0;
  let shots = 0;
  fixture.window.children = async () => {
    reading.resolve();
    return subtree.promise;
  };
  fixture.button.children = async () => {
    children++;
    return [];
  };
  fixture.module.screenshot = async () => {
    shots++;
    throw new Error("unexpected screenshot");
  };
  const backend = createHelperBackend({
    capability: "fixture",
    generation: 1,
    producer: fixture.createProducer(),
  });
  const state = backend
    .execute({
      method: "get_app_state",
      input: { app_ref: appRef(), include_screenshot: true },
      context: context(),
    })
    .catch((error) => error);
  await reading.promise;
  const stop = backend.execute({ method: "stop_computer_control", input: {}, context: context() });
  subtree.resolve([fixture.button]);
  await stop;
  assert.equal((await state).code, "controller_busy");
  assert.equal(children, 0);
  assert.equal(shots, 0);
  await backend.dispose();
});

for (const failure of ["keyUp", "mouseUp"]) {
  test(`interrupted ${failure} failure survives action, stop and close without skipping modifiers`, async (t) => {
    const fixture = createFixture();
    const drag = failure === "mouseUp";
    const waiting = Promise.withResolvers();
    const producer = fixture.createProducer({
      motionProfile: "smooth",
      motionDurationMs: 100,
      motionSegmentPixels: 20,
      delay: async () => {
        waiting.resolve();
        await new Promise(() => {});
      },
    });
    const backend = createHelperBackend({ capability: "fixture", generation: 1, producer });
    t.after(() => backend.dispose());
    await observe(producer, "session-a", { include_screenshot: true });
    const release = fixture.input[failure];
    fixture.input[failure] = async (button) => {
      await release(button);
      if (button !== "Ctrl") throw new Error("private native exception");
    };
    const request = drag
      ? {
          method: "left_click_drag",
          input: { from_target: [0, 0], to: [190, 80], modifiers: "ctrl", app_ref: appRef() },
        }
      : { method: "key", input: { text: "ctrl+a", hold_seconds: 1, repeat: 2, app_ref: appRef() } };
    const action = backend.execute({ ...request, context: context() });
    await waiting.promise;
    const stop = backend.execute({
      method: "stop_computer_control",
      input: {},
      context: context(),
    });
    const close = backend.close_session({ context: context() });
    const other = backend.close_session({ context: context("other") });
    const results = await Promise.allSettled([action, stop, close]);
    assert.deepEqual(await other, { closed: true });
    assert.deepEqual(
      fixture.log.filter(([name]) => name.endsWith("Up")),
      [drag ? ["input.mouseUp", "left"] : ["input.keyUp", "a"], ["input.keyUp", "Ctrl"]],
    );
    for (const result of results) {
      assert.equal(result.status, "rejected");
      assert.equal(result.reason.code, "internal");
      assert.deepEqual(result.reason.details, {
        reason: "input_release_failed",
        keyboard: !drag,
        pointer: drag,
      });
      assert.equal(result.reason.possiblySent, true);
      assert.equal(result.reason.retryable, false);
      assert.doesNotMatch(result.reason.message, /private native/u);
    }
    await expectCode(
      producer.dispatch("left_click", { target: 1, app_ref: appRef() }, context()),
      "ELEMENT_UNAVAILABLE",
    );
  });
}

for (const [method, input, failAt] of [
  ["key", { text: "Alt+Tab" }, "keyDown"],
  ["key", { text: "Ctrl+Shift+w", hold_seconds: 1 }, "keyDown"],
  ["left_click", { target: 1, strategy: "event", modifiers: "Alt" }, "keyDown"],
  ["left_click_drag", { from_target: [5, 6], to: [100, 80], modifiers: "Alt" }, "mouseDown"],
]) {
  test(`stop waits for unresolved ${input.text ?? method} ${failAt} and releases exactly attempted input`, async (t) => {
    const f = createFixture();
    const producer = f.createProducer({ motionProfile: "smooth" });
    const backend = createHelperBackend({ capability: "fixture", generation: 1, producer });
    t.after(() => backend.dispose());
    await observe(producer, "session-a", { include_screenshot: true });
    const pending = Promise.withResolvers();
    const returned = Promise.withResolvers();
    const down = f.input[failAt];
    f.input[failAt] = async (key) => {
      await down(key);
      pending.resolve();
      await returned.promise;
      throw namedError("PlatformError", "no receipt");
    };
    const request = backend.execute({
      method,
      input: { ...input, app_ref: appRef() },
      context: context(),
    });
    await Promise.race([
      pending.promise,
      request.then(() => assert.fail("missing staged dispatch")),
    ]);
    const stop = backend.execute({
      method: "stop_computer_control",
      input: {},
      context: context(),
    });
    const close = backend.close_session({ context: context() });
    assert.deepEqual(
      f.log.filter(([name]) => name.endsWith("Up")),
      [],
    );
    returned.resolve();
    const [failure, stopped, closed] = await Promise.allSettled([request, stop, close]);
    assert.equal(failure.status, "rejected");
    assert.equal(failure.reason.possiblySent, true);
    assert.equal(failure.reason.retryable, false);
    assert.equal(stopped.status, "fulfilled");
    assert.equal(closed.status, "fulfilled");
    const key = input.hold_seconds ? "Ctrl" : "Alt";
    assert.deepEqual(
      f.log.filter(([name]) => name.endsWith("Down") || name.endsWith("Up")),
      [
        ["input.keyDown", key],
        ...(failAt === "mouseDown"
          ? [
              ["input.mouseDown", "left"],
              ["input.mouseUp", "left"],
            ]
          : []),
        ["input.keyUp", key],
      ],
    );
  });
}

test("connection loss after the first modifier aborts a short chord, without pressing the next key", async (t) => {
  const f = createFixture();
  const producer = f.createProducer();
  const backend = createHelperBackend({ capability: "fixture", generation: 1, producer });
  t.after(() => backend.dispose());
  const disconnect = new AbortController();
  const down = f.input.keyDown;
  f.input.keyDown = async (key) => {
    await down(key);
    disconnect.abort();
  };
  await assert.rejects(
    backend.execute(
      {
        method: "key",
        input: { text: "Alt+Tab", app_ref: appRef() },
        context: context(),
      },
      { connectionSignal: disconnect.signal },
    ),
    { possiblySent: true, retryable: false },
  );
  assert.deepEqual(f.log, [
    ["input.keyDown", "Alt"],
    ["input.keyUp", "Alt"],
  ]);
});

test("a modifier explicitly rejected before dispatch is never released; aliases cannot hold twice", async (t) => {
  const f = createFixture();
  const producer = f.createProducer();
  t.after(() => producer.dispose());
  f.input.keyDown = async (key) => {
    f.log.push(["input.keyDown", key]);
    if (key === "Shift") throw Object.assign(new Error("not sent"), { possiblySent: false });
  };
  await assert.rejects(
    producer.dispatch(
      "key",
      { text: "ctrl+shift+a", hold_seconds: 1, app_ref: appRef() },
      context(),
    ),
  );
  assert.deepEqual(f.log, [
    ["input.keyDown", "Ctrl"],
    ["input.keyDown", "Shift"],
    ["input.keyUp", "Ctrl"],
  ]);
  f.log.length = 0;
  await expectCode(
    producer.dispatch("key", { text: "ctrl+control+a", app_ref: appRef() }, context()),
    "INVALID_REQUEST",
  );
  await expectCode(
    producer.dispatch("key", { text: "alt+option", app_ref: appRef() }, context()),
    "INVALID_REQUEST",
  );
  assert.deepEqual(f.log, []);
});

test("legacy simulators keep atomic shortcuts and drags without speculative key or mouse releases", async (t) => {
  const f = createFixture();
  delete f.input.keyDown;
  delete f.input.mouseDown;
  const producer = f.createProducer();
  t.after(() => producer.dispose());
  await observe(producer, "session-a", { include_screenshot: true });
  await producer.dispatch("key", { text: "Ctrl+a", app_ref: appRef() }, context());
  await producer.dispatch(
    "left_click_drag",
    { from_target: 1, to: 3, modifiers: "Ctrl", app_ref: appRef() },
    context(),
  );
  assert.deepEqual(
    f.log.filter(([name]) => name.startsWith("input.")),
    [
      ["input.chord", "a", ["Ctrl"]],
      ["input.drag", f.button, f.field, { held: ["Ctrl"] }],
    ],
  );
});

test("foreground-only voice typing never refocuses the field", async () => {
  for (const mode of ["safe", "missing", "password", "disabled"]) {
    const f = createFixture();
    f.field.focused = mode !== "missing";
    f.field.sensitive = mode === "password";
    f.field.enabled = mode !== "disabled";
    const focused = mode === "safe";
    const producer = f.createProducer();
    await observe(producer);
    const run = producer.dispatch(
      "type",
      { target: 3, app_ref: appRef(), strategy: "event", text: "fixture" },
      { ...context(), requireForeground: true },
    );
    if (focused) await run;
    else await assert.rejects(run, { code: "FOREGROUND_REQUIRED" });
    assert.deepEqual(f.log, focused ? [["input.typeText", "fixture"]] : []);
    await producer.dispose();
  }
});
