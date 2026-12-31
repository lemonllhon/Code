import assert from "node:assert/strict";
import { createConnection } from "node:net";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import type { HostToAssistantMessage } from "@lcode/shared/desktop-assistant";
import { createDesktopAssistantMainController } from "./desktopAssistantMainController.js";
import { createDesktopAssistantOverlayBridge } from "./desktopAssistantOverlayBridge.js";
import type { SpawnAssistantBridgeOptions } from "./desktopAssistantProcessTransport.js";

const context = { workspacePath: "/project", sessionId: "session-a" };
const click = { kind: "clickRipple", x: -121, y: 234, label: "点击" } as const;

function fixture(
  readOverlayEnabled = async () => true,
  platform: NodeJS.Platform = "win32",
  shutdownGate?: Promise<void>,
  probeGate?: Promise<void>,
) {
  const messages: HostToAssistantMessage[] = [];
  const launches: SpawnAssistantBridgeOptions[] = [];
  const closed: string[] = [];
  const controller = createDesktopAssistantMainController({
    platform,
    readOverlayEnabled,
    logger: { info() {}, warn() {}, error() {} },
    broadcastState() {},
    focusAndNavigateWindow: () => assert.fail("must not focus any window"),
    attachLocalDesktopHost: () => assert.fail("must not create a session attachment"),
    probeComponent: async () => {
      await probeGate;
      return {
        binaryPath: "/verified/lcode-dive",
        status: {
          state: "ready",
          version: "0.2.0",
          protocolVersion: 1,
          expectedProtocolVersion: 1,
          binarySource: "workspace-build",
          offlineReady: true,
          hasExecutor: false,
          checkedAt: 100,
        },
        diagnostic: { timestamp: 100, category: "component", code: "component_ready" },
      };
    },
    spawnProcess(options) {
      launches.push(options);
      const exit = { code: 0, signal: null };
      return {
        pid: 42,
        exited: Promise.resolve(exit),
        send(message) {
          messages.push(message);
          return true;
        },
        async shutdown(reason) {
          closed.push(reason);
          if (shutdownGate) await shutdownGate;
          options.onExit({ ...exit, expected: true });
        },
        kill() {
          options.onExit({ ...exit, expected: true });
        },
      };
    },
  });
  controller.syncWindowContext(4, context);
  function hello(nonce = launches[0]!.nonce) {
    launches[0]!.onMessage({
      type: "assistant.hello",
      protocol: "lcode-dive-bridge",
      protocolVersion: 1,
      assistantVersion: "0.2.0",
      pid: 42,
      nonce,
      capabilities: [],
    });
  }
  return { controller, messages, launches, closed, hello };
}

test("a fast completed turn survives cold component discovery and the first handshake", async () => {
  const gate = Promise.withResolvers<void>();
  const { controller, launches, messages, hello } = fixture(
    undefined,
    "win32",
    undefined,
    gate.promise,
  );
  const discovery = controller.checkComponent();
  const turn = { type: "cua-operation-state", ...context, active: true, turnId: "fast" } as const;
  controller.onCuaOperationStateChanged(turn, 4);
  assert.equal(controller.emitOverlayEvent(click, context.sessionId), true);
  controller.onCuaOperationStateChanged({ ...turn, active: false }, 4);
  await flush();
  assert.equal(launches.length, 0);
  gate.resolve();
  await discovery;
  await flush();
  assert.equal(launches.length, 1);
  hello();
  assert.deepEqual(
    messages.filter((m) => m.type === "host.overlayEvent").map((m) => m.event),
    [click],
  );
  await controller.shutdown();
});

test("a new turn revokes a cold completed turn before the first handshake", async () => {
  const gate = Promise.withResolvers<boolean>();
  const { controller, launches, messages, hello } = fixture(() => gate.promise);
  await controller.checkComponent();
  const turn = { type: "cua-operation-state", ...context, active: true, turnId: "first" } as const;
  controller.onCuaOperationStateChanged(turn, 4);
  assert.equal(controller.emitOverlayEvent(click, context.sessionId), true);
  controller.onCuaOperationStateChanged({ ...turn, active: false }, 4);
  controller.onCuaOperationStateChanged({ ...turn, turnId: "second" }, 4);
  const next = { ...click, x: 741 };
  assert.equal(controller.emitOverlayEvent(next, context.sessionId), true);
  gate.resolve(true);
  await flush();
  assert.equal(launches.length, 1);
  hello();
  assert.deepEqual(
    messages.filter((m) => m.type === "host.overlayEvent").map((m) => m.event),
    [next],
  );
  await controller.shutdown();
});

test("a cancelled passive turn drops pending preferences, pending hello and late frames", async () => {
  for (const active of [false, true]) {
    const gate = Promise.withResolvers<boolean>();
    const { controller, launches, messages, hello, closed } = fixture(() => gate.promise);
    await controller.checkComponent();
    const turn = {
      type: "cua-operation-state",
      ...context,
      active: true,
      turnId: "stopped",
    } as const;
    controller.onCuaOperationStateChanged(turn, 4);
    const send = (turnId: string) =>
      controller.emitOverlayEvent(
        click,
        context.sessionId,
        undefined,
        context.workspacePath,
        turnId,
      );
    assert.equal(send("stopped"), true);
    if (active) {
      gate.resolve(true);
      await flush();
      assert.equal(launches.length, 1);
    }
    controller.onCuaOperationStateChanged({ ...turn, active, interrupted: true }, 4);
    gate.resolve(true);
    await flush();
    if (active) {
      assert.equal(closed.length, 1);
      hello();
    } else assert.equal(launches.length, 0);
    assert.equal(messages.length, 0);
    assert.equal(send("stopped"), false);
    assert.equal(controller.emitOverlayEvent(click, context.sessionId), false);
    controller.onCuaOperationStateChanged({ ...turn, turnId: "next" }, 4);
    assert.equal(send("stopped"), false);
    assert.equal(send("next"), true);
    await controller.shutdown();
  }
});

test("authenticated CUA actions reach a passive display without opening or binding the island", async (t) => {
  const { controller, messages, launches, closed, hello } = fixture();
  await controller.checkComponent();
  const bridge = createDesktopAssistantOverlayBridge({
    onOverlayEvent: (event, sessionId, workspaceKey, turnId) =>
      controller.emitOverlayEvent(event, sessionId, undefined, workspaceKey, turnId),
  });
  t.after(async () => {
    await bridge.close();
    await controller.shutdown();
  });
  await bridge.ready;
  const drag = { kind: "dragPath", fromX: -121, fromY: 234, toX: 80, toY: 91, label: "拖动" };
  const scroll = { kind: "cursorMove", x: 80, y: 91, label: "滚动" };
  const target = {
    token: bridge.token,
    sessionId: context.sessionId,
    workspaceKey: context.workspacePath,
    turnId: "current",
  };
  controller.onCuaOperationStateChanged(
    { type: "cua-operation-state", ...context, turnId: target.turnId, active: true },
    4,
  );
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(bridge.socketPath);
    socket.once("error", reject);
    socket.once("close", () => resolve());
    socket.end(
      [
        { token: bridge.token, sessionId: "other-session", event: click },
        { token: bridge.token, sessionId: 123, event: click },
        { ...target, workspaceKey: "different", event: click },
        { ...target, turnId: 123, event: click },
        { ...target, turnId: "old", event: click },
        { ...target, events: [click, drag, scroll] },
        { ...target, turnId: "old", event: { kind: "clear" } },
      ]
        .map((frame) => JSON.stringify(frame))
        .join("\n") + "\n",
    );
  });
  await flush();
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0]?.extraArgs, ["--overlay-only"]);
  assert.equal(messages.length, 0);
  hello();
  const events = messages.filter((m) => m.type === "host.overlayEvent");
  assert.deepEqual(
    events.map((m) => m.event),
    [click, drag, scroll],
  );
  assert.deepEqual(
    events.map((m) => m.seq),
    [1, 2, 3],
  );
  assert.equal(controller.getSnapshot().status, "stopped");
  controller.syncWindowContext(4, { ...context, sessionId: "session-b" });
  assert.equal(closed.length, 1);
  assert.equal(controller.emitOverlayEvent(click, context.sessionId), false);
});

test("turn-scoped frames distinguish windows sharing a session and reject an untracked turn", async () => {
  const { controller, messages, hello } = fixture();
  await controller.checkComponent();
  controller.syncWindowContext(5, context);
  for (const windowId of [4, 5]) {
    controller.onCuaOperationStateChanged(
      { type: "cua-operation-state", ...context, active: true, turnId: String(windowId) },
      windowId,
    );
  }
  const send = (turnId?: string) =>
    controller.emitOverlayEvent(click, context.sessionId, undefined, context.workspacePath, turnId);
  assert.equal(send(), false);
  assert.equal(send("old"), false);
  assert.equal(send("5"), true);
  controller.onOwnerWindowClosed(4);
  await flush();
  hello();
  assert.equal(messages.filter((message) => message.type === "host.overlayEvent").length, 1);
  await controller.shutdown();
});

test("disabled, unsupported, remote and ambiguous sources never open an overlay", async () => {
  for (const { controller, launches } of [
    fixture(async () => false),
    fixture(async () => {
      throw new Error("settings unavailable");
    }),
    fixture(undefined, "darwin"),
    fixture(undefined, "linux"),
  ]) {
    await controller.checkComponent();
    controller.emitOverlayEvent(click, context.sessionId);
    await flush();
    assert.equal(launches.length, 0);
    await controller.shutdown();
  }
  const { controller, launches } = fixture();
  await controller.checkComponent();
  controller.syncWindowContext(5, { ...context, sessionId: "session-b" });
  assert.equal(controller.emitOverlayEvent(click), false);
  controller.onCuaOperationStateChanged(
    { type: "cua-operation-state", ...context, turnId: "old", active: true },
    4,
  );
  controller.syncWindowContext(4, { ...context, remoteSessionId: "remote" });
  controller.onCuaOverlayEvent({ type: "cua-overlay-event", ...context, event: click }, 4);
  await flush();
  assert.equal(launches.length, 0);
  await controller.shutdown();
});

test("pending preference reads, failed handshakes and an exited owner cannot replay clicks", async () => {
  const settings = Promise.withResolvers<boolean>();
  const { controller, launches, messages, hello } = fixture(() => settings.promise);
  await controller.checkComponent();
  controller.emitOverlayEvent(click, context.sessionId);
  controller.onOwnerWindowClosed(4);
  settings.resolve(true);
  await flush();
  assert.equal(launches.length, 0);
  controller.syncWindowContext(4, context);
  controller.emitOverlayEvent(click, context.sessionId);
  await flush();
  hello("invalid");
  hello();
  assert.equal(messages.length, 0);
  controller.onOwnerHostExited(4);
  assert.equal(controller.emitOverlayEvent(click, context.sessionId), false);
  await controller.shutdown();
});

test("a closing passive process is joined when the app shuts down and stale hello cannot display frames", async () => {
  const gate = Promise.withResolvers<void>();
  const { controller, messages, hello } = fixture(undefined, "win32", gate.promise);
  await controller.checkComponent();
  controller.emitOverlayEvent(click, context.sessionId);
  await flush();
  controller.onOwnerWindowClosed(4);
  let done = false;
  const shutdown = controller.shutdown().then(() => {
    done = true;
  });
  hello();
  await flush();
  assert.equal(done, false);
  assert.deepEqual(messages, []);
  gate.resolve();
  await shutdown;
  assert.equal(done, true);
});

test("owner settings refresh clears rendered feedback and prevents a disabled restart", async () => {
  let enabled = true;
  const { controller, launches, closed, hello } = fixture(async () => enabled);
  await controller.checkComponent();
  controller.onCuaOverlayEvent({ type: "cua-overlay-event", ...context, event: click }, 4);
  await flush();
  hello();
  enabled = false;
  controller.syncWindowContext(4, {});
  await flush();
  assert.equal(closed.length, 1);
  controller.emitOverlayEvent(click, context.sessionId);
  await flush();
  assert.equal(launches.length, 1);
  await controller.shutdown();
});
