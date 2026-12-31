// P0 共用 Computer Use（固定版本 Helper 真实联调）：
// 覆盖跨进程设备锁、Helper 助手自点拦截、长按与平滑拖动中多入口并发接管（仅派发一次、键鼠只释放一次）及新轮隔离。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { callBrokerMethod, mintBrokerSocketPath, probeHelperHealth } from "@lcode/lcode-cua/broker";
import {
  resetCapturedLCodeCuaBrokerCredentialsForTest,
  sanitizeLCodeRuntimeEnv,
} from "@lcode/shared";
import { readPinnedCuaHelperReleaseConfig } from "../../../scripts/cua-helper-release-registry.mjs";
import { frameIdOf } from "../../../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/result-envelope.mjs";
import { createCuaTakeoverCoordinator } from "../../services/src/domains/session/agent-host/cuaTakeoverCoordinator.ts";
import { interactionBackgroundHandlers } from "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/commands/handlers/interaction-background.ts";

const helperRoot = process.env.LCODE_CUA_BRIDGE_FIXTURE_ROOT;
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function buildMockXa11y() {
  const events = [];
  const holdStarted = Promise.withResolvers();
  const dragStarted = Promise.withResolvers();
  const elem = {
    pid: 43,
    actions: [],
    bounds: { x: 10, y: 10, width: 120, height: 110 },
    visible: true,
    enabled: true,
    raw: {},
    children: async () => [],
  };
  const field = {
    ...elem,
    role: "text_field",
    stableId: "f1",
    name: "Input",
    editable: true,
    focused: true,
    value: "",
    async focus() {},
  };
  const targetBtn = {
    ...elem,
    bounds: { x: 160, y: 10, width: 80, height: 40 },
    role: "button",
    stableId: "b2",
    name: "DropZone",
    editable: false,
    focused: false,
  };
  const win = {
    ...elem,
    role: "window",
    raw: { window_id: 77, main: true },
    stableId: "77",
    name: "Target",
    active: true,
    children: async () => [field, targetBtn],
  };
  const makeApp = (pid, name, bundleId) => ({
    name,
    pid,
    isForeground: true,
    windows: async () => [win],
    asElement: () => ({
      ...elem,
      pid,
      role: "application",
      name,
      raw: { bundle_id: bundleId },
      children: async () => [win],
    }),
  });
  const sim = {
    press() {},
    chord() {},
    moveTo() {},
    scroll() {},
    click() {
      events.push("click");
    },
    typeText() {},
    keyDown(key) {
      events.push(`keyDown:${key}`);
      holdStarted.resolve();
    },
    keyUp(key) {
      events.push(`keyUp:${key}`);
    },
    mouseDown() {
      events.push("mouseDown");
      dragStarted.resolve();
    },
    mouseUp() {
      events.push("mouseUp");
    },
    drag() {
      events.push("drag");
    },
  };
  const xa11y = {
    App: {
      list: async () => [
        makeApp(43, "TargetApp", "test.target"),
        makeApp(8888, "LCode Dive", "dev.lcode.dive"),
      ],
    },
    inputSim: () => sim,
    screenshot: async () => ({
      width: 100,
      height: 100,
      mappingAvailable: true,
      imageToDesktop: (x, y) => [x + 10, y + 10],
      toPng: () => PNG_1X1,
    }),
  };
  return { xa11y, events, holdStarted, dragStarted };
}

test(
  "pinned Helper: two-window deviceLease, self-click, hold/drag multi-entry takeover, and new turn isolation",
  { skip: !helperRoot, timeout: 25_000 },
  async (t) => {
    const { runHelperProcess } = await import(
      pathToFileURL(resolve(helperRoot, "helper-entry.js")).href
    );
    const { withDeviceLease } = await import(
      pathToFileURL(resolve(helperRoot, "src/helper/helper-device-lease.js")).href
    );

    const lockDir = await mkdtemp(join(tmpdir(), "lcode-p0-lock-"));
    t.after(() => rm(lockDir, { recursive: true, force: true }));
    const lockPath = join(lockDir, "device.lock");
    const holdLock = Promise.withResolvers();
    const lockAcquired = Promise.withResolvers();
    const firstLease = withDeviceLease(async () => {
      lockAcquired.resolve();
      await holdLock.promise;
    }, lockPath);
    await lockAcquired.promise;
    await assert.rejects(
      withDeviceLease(async () => {}, lockPath),
      (err) =>
        err.code === "controller_busy" && err.possiblySent === false && err.retryable === false,
    );
    holdLock.resolve();
    await firstLease;

    const { xa11y, events, holdStarted, dragStarted } = buildMockXa11y();
    const socketPath = mintBrokerSocketPath();
    const auth = { capability: randomUUID(), generation: 0 };
    const helper = runHelperProcess({
      args: { socketPath, parentPid: process.pid },
      platform: "win32",
      motionProfile: "smooth",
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
    assert.equal(health.helperVersion, (await readPinnedCuaHelperReleaseConfig()).version);
    assert.ok(health.features.includes("deviceLease") && health.features.includes("turnTakeover"));

    sanitizeLCodeRuntimeEnv({
      LCODE_CUA_PERMISSION_BROKER_SOCKET: socketPath,
      LCODE_CUA_PLUGIN_AUTHORITY: auth.capability,
    });
    t.after(() => resetCapturedLCodeCuaBrokerCredentialsForTest());

    const sessionId = randomUUID();
    const baseCtx = {
      sessionId,
      workspaceKey: "/fixture",
      runtimeScope: "main",
      clientMode: "desktop-continuous",
      deliveryKind: "desktop-continuous",
    };
    const execute = (method, input, turnId) =>
      callBrokerMethod({
        socketPath,
        ...auth,
        method: "execute",
        timeoutMs: 17_000,
        params: {
          context: { ...baseCtx, turnId },
          method,
          input,
          deadlineAtMs: Date.now() + 17_000,
        },
      });

    await assert.rejects(
      execute("get_app_state", { app_ref: { pid: 8888, window_id: 77 } }, "t-self"),
      (err) =>
        err.code === "permission_denied" && err.possiblySent === false && err.retryable === false,
    );

    const hostTakeover = createCuaTakeoverCoordinator();
    const broadcasts = [];
    hostTakeover.onDidChange((e) => broadcasts.push(e));
    let cliDispatchCount = 0;
    let activeTurn = "turn-hold";
    const record = {
      workspace: { workspacePath: "/fixture" },
      app: {
        sessionId,
        runtime: { getActiveTurnInfo: () => (activeTurn ? { turnId: activeTurn } : undefined) },
      },
    };
    const cliTakeover = (turnId, clientId) =>
      hostTakeover.runCommand({
        workspaceKey: "/fixture",
        envelope: {
          commandId: randomUUID(),
          clientId,
          sessionId,
          type: "takeOverComputerUse",
          payload: { expectedTurnId: turnId },
          issuedAt: Date.now(),
        },
        dispatch: async () => {
          cliDispatchCount += 1;
          await interactionBackgroundHandlers.takeOverComputerUse(
            { getRecord: () => record, getActiveCuaTurn: () => activeTurn },
            { type: "takeOverComputerUse", sessionId, payload: { expectedTurnId: turnId } },
          );
          return { commandId: "cli", status: "accepted", revisionAtDecision: 1 };
        },
      });

    const heldAction = assert.rejects(
      execute(
        "key",
        { app_ref: { pid: 43, window_id: 77 }, text: "ArrowLeft", hold_seconds: 6, repeat: 2 },
        "turn-hold",
      ),
      { code: "controller_busy", possiblySent: true },
    );
    await holdStarted.promise;
    const [mainHoldAck, diveHoldAck] = await Promise.all([
      cliTakeover("turn-hold", "renderer-main"),
      cliTakeover("turn-hold", "desktop-assistant-1"),
    ]);
    await heldAction;
    assert.equal(mainHoldAck.status, "accepted");
    assert.equal(diveHoldAck.status, "accepted");
    assert.equal(cliDispatchCount, 1);
    assert.deepEqual(events, ["keyDown:ArrowLeft", "keyUp:ArrowLeft"]);

    events.length = 0;
    activeTurn = "turn-drag";
    const dragObs = await execute(
      "get_app_state",
      { app_ref: { pid: 43, window_id: 77 }, include_screenshot: true },
      "turn-drag",
    );
    const frameId = frameIdOf(dragObs);
    assert.ok(frameId);
    const dragAction = assert.rejects(
      execute(
        "left_click_drag",
        {
          app_ref: { pid: 43, window_id: 77 },
          from_target: { type: "coordinate", frame_id: frameId, x: 10, y: 10 },
          to: { type: "coordinate", frame_id: frameId, x: 80, y: 80 },
        },
        "turn-drag",
      ),
      (err) => err.code === "controller_busy",
    );
    await dragStarted.promise;
    const [diveDragAck, mainDragAck] = await Promise.all([
      cliTakeover("turn-drag", "desktop-assistant-1"),
      cliTakeover("turn-drag", "renderer-main"),
    ]);
    await dragAction;
    assert.equal(diveDragAck.status, "accepted");
    assert.equal(mainDragAck.status, "accepted");
    assert.equal(cliDispatchCount, 2);
    assert.equal(events.filter((e) => e === "mouseUp").length, 1);
    assert.equal(
      broadcasts.filter((b) => b.turnId === "turn-drag" && b.state === "released").length,
      1,
    );

    const freshStop = await execute("stop_computer_control", {}, "turn-fresh");
    assert.equal(freshStop.structuredContent.stopped, true);
    hostTakeover.dispose();
  },
);
