import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { loadSource } from "./main-runtime-test-fixture.mjs";

async function fixture(t) {
  const { BrowserGuestManager, testElectron } = await loadSource(
    t,
    "src/main/browser-view/browserGuestManager.ts",
  );
  const warnings = [];
  const manager = new BrowserGuestManager();
  manager.residencyOptions.warn = (message) => warnings.push(message);
  t.after(() => manager.disposeAll());
  function attach(id) {
    const events = [];
    const guest = Object.assign(new EventEmitter(), {
      id,
      getType: () => "webview",
      isDestroyed: () => false,
      getURL: () => "about:blank",
      getTitle: () => "fixture",
      getZoomFactor: () => 1,
      close() {},
      debugger: Object.assign(new EventEmitter(), {
        attached: false,
        attach() {
          this.attached = true;
        },
        detach() {
          this.attached = false;
        },
        isAttached() {
          return this.attached;
        },
        async sendCommand(method) {
          events.push(method);
        },
      }),
    });
    testElectron.webContents.fromId = () => guest;
    assert.equal(manager.attachGuest("tab", id).ok, true);
    return { guest, events };
  }
  const { guest, events } = attach(1);
  await Promise.resolve();
  const tab = manager.tabs.get("tab");
  guest.debugger.detach();
  tab.cdpAttached = false;
  events.length = 0;
  const gate = Promise.withResolvers();
  guest.debugger.sendCommand = async (method) => {
    events.push(method);
    if (method === "Page.enable") await gate.promise;
  };
  const send = (check) =>
    manager.sendGuestCdpCommand(tab, guest, "Input.dispatchMouseEvent", {}, undefined, check);
  return { manager, guest, tab, gate, events, warnings, send, attach, testElectron };
}

test("concurrent commands share recovery and cancellation only blocks the cancelled input", async (t) => {
  const { send, gate, events } = await fixture(t);
  const controller = new AbortController();
  const first = send(() => controller.signal.throwIfAborted());
  const second = send();
  controller.abort();
  gate.resolve();
  await assert.rejects(first, { name: "AbortError" });
  await second;
  assert.deepEqual(events, ["Page.enable", "Input.dispatchMouseEvent"]);
});

test("a crash during recovery blocks viewport replay and mouse input", async (t) => {
  const { guest, tab, send, gate, events, warnings } = await fixture(t);
  tab.viewportOverride = { width: 800, height: 600 };
  const input = send();
  guest.emit("render-process-gone", {}, { reason: "crashed", exitCode: 5 });
  gate.resolve();
  await assert.rejects(input);
  assert.deepEqual(events, ["Page.enable"]);
  assert.equal(guest.debugger.isAttached(), false);
  assert.ok(
    warnings.some((message) => message.includes("crashed") && message.includes("generation=1")),
  );
});

for (const fail of [false, true]) {
  test(`old recovery ${fail ? "failure" : "success"} cannot affect the next guest`, async (t) => {
    const { manager, tab, send, gate, events, attach } = await fixture(t);
    const input = send();
    const next = attach(2);
    await Promise.resolve();
    assert.equal(tab.guestCdpRestoreFlight, undefined);
    const pending = Promise.withResolvers();
    next.guest.debugger.sendCommand = () => pending.promise;
    const current = manager.sendGuestCdpCommand(tab, next.guest, "Runtime.evaluate");
    if (fail) gate.reject(new Error("old guest gone"));
    else gate.resolve();
    await assert.rejects(input);
    assert.equal(tab.cdpAttached, true);
    assert.equal(tab.pendingCdpCommands, 1);
    assert.deepEqual(events, ["Page.enable"]);
    pending.resolve();
    await current;
    assert.equal(tab.pendingCdpCommands, 0);
  });
}

test("detaching during a native screenshot restore prevents capture and releases its lease", async (t) => {
  const { manager, tab, guest, gate, events } = await fixture(t);
  const ready = Promise.withResolvers();
  let released = false;
  manager.readTabViewport = async () => ({ width: 800, height: 600 });
  manager.screenshotSurfaceCoordinator = {
    prepare: async () => ({
      webContentsId: guest.id,
      surfaceScale: 0.5,
      release() {
        released = true;
      },
    }),
  };
  manager.resizeScreenshotToCssPixels = () => "image";
  tab.viewportOverride = { width: 800, height: 600 };
  guest.capturePage = async () => {
    events.push("capturePage");
    return { toPNG: () => Buffer.from("image") };
  };
  guest.debugger.sendCommand = async (method) => {
    events.push(method);
    ready.resolve();
    await gate.promise;
  };
  const capture = manager.execute("tab", { method: "screenshot", tabId: "tab" });
  await ready.promise;
  tab.guestLifecycle = "detaching";
  gate.resolve();
  assert.equal((await capture).ok, false);
  assert.equal(released, true);
  assert.deepEqual(events, ["Page.enable"]);
});

test("an old abandoned capture cannot occupy or release a replacement's quota", async (t) => {
  const { manager, tab, attach } = await fixture(t);
  const previous = Promise.withResolvers();
  manager.abandonBackendCapture(tab.tabId, previous.promise);
  attach(2);
  assert.equal(manager.abandonedScreenshotCaptures.has(tab.tabId), false);
  const current = Promise.withResolvers();
  manager.abandonBackendCapture(tab.tabId, current.promise);
  previous.resolve();
  await previous.promise;
  assert.equal(manager.abandonedScreenshotCaptures.has(tab.tabId), true);
  current.resolve();
  await current.promise;
  assert.equal(manager.abandonedScreenshotCaptures.has(tab.tabId), false);
});

test("a late attach cannot revive a guest during teardown", async (t) => {
  const { manager, tab, guest } = await fixture(t);
  tab.guestLifecycle = "detaching";
  assert.equal(manager.attachGuest("tab", guest.id).ok, false);
  assert.equal(tab.guestLifecycle, "detaching");
  assert.equal(guest.debugger.isAttached(), false);
});

test("tool window moves wait for native work, including captures abandoned by the caller", async (t) => {
  const { manager, tab, guest, gate, send } = await fixture(t);
  const move = () => manager.detachGuestBeforeReplacement(tab.tabId, guest.id, 0, true);
  const input = send();
  try {
    assert.equal(await move(), false);
    assert.equal(tab.guestLifecycle, "attached");
  } finally {
    gate.resolve();
    await input;
  }
  const capture = Promise.withResolvers();
  manager.abandonBackendCapture(tab.tabId, capture.promise);
  assert.equal(await move(), false);
  assert.equal(guest.debugger.isAttached(), true);
  capture.resolve();
  await capture.promise;
  // 空闲的 Electron webview 在开着调试器时仍可能返回 true。
  guest.isBeingCaptured = () => true;
  assert.equal(await move(), true);
});

test("only the last completed native command starts a fresh idle interval", async (t) => {
  const { manager, guest, tab, gate, send } = await fixture(t);
  gate.resolve();
  await send();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  manager.clearGuestCdpIdleRelease(tab);
  manager.cdpIdleReleaseMs = 100;
  await send();
  const command = Promise.withResolvers();
  guest.debugger.sendCommand = () => command.promise;
  const pending = send();
  assert.equal(tab.guestCdpIdleTimer, undefined);
  guest.debugger.sendCommand = async () => {};
  await send();
  assert.equal(tab.guestCdpIdleTimer, undefined);
  command.resolve();
  await pending;
  t.mock.timers.tick(99);
  assert.equal(guest.debugger.isAttached(), true);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(guest.debugger.isAttached(), false);
});

test("a retired tool window guest cannot reattach before DOM removal or replace its successor", async (t) => {
  const { manager, tab, guest, attach, testElectron } = await fixture(t);
  assert.equal(await manager.detachGuestBeforeReplacement(tab.tabId, guest.id, 0, true), true);
  assert.equal(manager.attachGuest(tab.tabId, guest.id).ok, false);
  assert.equal(guest.debugger.isAttached(), false);
  const next = attach(2);
  testElectron.webContents.fromId = () => guest;
  assert.equal(manager.attachGuest(tab.tabId, guest.id).ok, false);
  assert.equal(tab.guest, next.guest);
  assert.equal(next.guest.debugger.isAttached(), true);
});

test("repeated attach after idle leaves the next command responsible for CDP replay", async (t) => {
  const { manager, guest, events, send, gate } = await fixture(t);
  assert.equal(manager.attachGuest("tab", guest.id, { active: true }).ok, true);
  assert.equal(guest.listenerCount("destroyed"), 1);
  gate.resolve();
  await send();
  assert.deepEqual(events, ["Page.enable", "Input.dispatchMouseEvent"]);
});

test("cancelling an active evaluation still terminates it on the original debug session", async (t) => {
  const { manager, guest, events } = await fixture(t);
  const running = Promise.withResolvers();
  const evaluation = Promise.withResolvers();
  const controller = new AbortController();
  guest.debugger.sendCommand = async (method) => {
    events.push(method);
    if (method === "Runtime.evaluate") {
      running.resolve();
      return evaluation.promise;
    }
  };
  const result = manager.execute(
    "tab",
    { method: "playwright", tabId: "tab", action: { name: "evaluate", expression: "42" } },
    controller.signal,
  );
  await running.promise;
  controller.abort();
  evaluation.resolve({ result: { value: 42 } });
  assert.equal((await result).error.code, "cancelled");
  assert.deepEqual(events, ["Page.enable", "Runtime.evaluate", "Runtime.terminateExecution"]);
});

test("replacement during recording preparation restores the original viewport before rebind", async (t) => {
  const { manager, tab, guest, gate, attach } = await fixture(t);
  gate.resolve();
  const ready = Promise.withResolvers();
  const prepared = Promise.withResolvers();
  manager.screenshotSurfaceCoordinator = {
    prepare: () => {
      ready.resolve();
      return prepared.promise;
    },
  };
  const recording = manager.createRecordingEntry(tab.owner, tab);
  manager.recordings.set(recording.id, recording);
  const execution = manager.runRecording(recording, tab, { showCursor: false });
  await ready.promise;
  attach(2);
  const inherited = tab.viewportOverride;
  await manager.updateViewportFromRenderer("tab", { width: 900, height: 650 }, 0);
  prepared.resolve({ webContentsId: guest.id, release() {} });
  await assert.rejects(execution);
  assert.equal(inherited, undefined);
  assert.deepEqual(tab.viewportOverride, { width: 900, height: 650 });
});

test("a tab closed while awaiting its viewport cannot leak into public summaries", async (t) => {
  const { BrowserGuestManager } = await loadSource(
    t,
    "src/main/browser-view/browserGuestManager.ts",
  );
  const manager = new BrowserGuestManager();
  const tab = {
    tabId: "test-tab",
    lifecycle: "active",
    cachedUrl: "https://example.test",
    cachedTitle: "Test",
    owner: {},
  };
  manager.readTabViewport = async () => {
    tab.lifecycle = "closed";
    return { width: 800, height: 600 };
  };
  await assert.rejects(manager.summary(tab), { name: "AbortError" });
});

test("guest recovery rechecks closed state after its asynchronous restore", async (t) => {
  const { BrowserGuestManager } = await loadSource(
    t,
    "src/main/browser-view/browserGuestManager.ts",
  );
  const manager = new BrowserGuestManager();
  const guest = {};
  const tab = { lifecycle: "active", guest };
  manager.restoreGuestState = async () => {
    tab.lifecycle = "closed";
    return true;
  };
  assert.equal(await manager.restoreReboundGuest(tab, guest), null);
});

test("guest closed during recovery persistence cannot be returned as ready", async (t) => {
  const { BrowserGuestManager } = await loadSource(
    t,
    "src/main/browser-view/browserGuestManager.ts",
  );
  const manager = new BrowserGuestManager();
  const guest = {};
  const tab = { lifecycle: "active", guest };
  manager.restoreGuestState = async () => true;
  manager.persistShell = async () => {
    tab.lifecycle = "closed";
  };
  assert.equal(await manager.restoreReboundGuest(tab, guest), null);
});
