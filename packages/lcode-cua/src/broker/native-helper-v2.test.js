import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import test from "node:test";
import { mintBrokerSocketPath } from "./broker.js";
import { createNativeCuaHelperV2Client, probeNativeCuaHelperV2 } from "./native-helper-v2.js";
import { createBrokerComputerUseRuntime } from "./runtime.js";

test("probeNativeCuaHelperV2 gracefully falls back to legacy Helper 1.0.10 when binary is absent", async () => {
  const missing = await probeNativeCuaHelperV2({ binaryPath: "/nonexistent/lcode-cua-native" });
  assert.equal(missing.available, false);
  assert.equal(missing.fallbackToLegacyHelper, true);
  assert.equal(missing.reason, "binary_missing");
});

test("probeNativeCuaHelperV2 & createNativeCuaHelperV2Client verify compiled Rust lcode-cua-native binary offline when built", async (t) => {
  const exe = process.platform === "win32" ? "lcode-cua-native.exe" : "lcode-cua-native";
  const debugCandidate = resolve(
    import.meta.dirname,
    "../../../../crates/lcode-cua-native/target/debug",
    exe,
  );
  const releaseCandidate = resolve(
    import.meta.dirname,
    "../../../../crates/lcode-cua-native/target/release",
    exe,
  );
  const candidate = existsSync(releaseCandidate) ? releaseCandidate : debugCandidate;
  if (!existsSync(candidate)) {
    t.skip("lcode-cua-native binary not built yet");
    return;
  }
  const probed = await probeNativeCuaHelperV2({ binaryPath: candidate });
  assert.equal(probed.available, true);
  assert.equal(probed.protocol, "lcode-cua-native/v2");
  assert.equal(probed.fallbackToLegacyHelper, false);
  assert.ok(probed.features.includes("pointerLease"));
  assert.ok(probed.features.includes("humanYield"));

  const client = createNativeCuaHelperV2Client({ binaryPath: candidate });
  t.after(() => client.dispose());
  const info = await client.call("broker_info");
  assert.equal(info.protocol, "lcode-cua-native/v2");

  const paused = await client.call("report_human_input", {
    kind: "mouseClick",
    extraInfo: 0,
    nowMs: 1_000,
  });
  assert.equal(paused.canExecute, false);

  const pollReady = await client.call("check_yield_state", { nowMs: 4_500 });
  assert.equal(pollReady.canExecute, false);
  const resumed = await client.call("acknowledge_resume", {});
  assert.equal(resumed.resumed, true);
});

test(
  "broker runtime emits live overlay pipe frames for element clicks & visual tools and enforces Human-Yield before broker dispatch",
  { timeout: 5000 },
  async (t) => {
    const overlaySocketPath = mintBrokerSocketPath();
    const overlayToken = "test-overlay-secret-token";
    const receivedFrames = [];
    let resolveExpectedFrames;
    const gotFrames = new Promise((res) => {
      resolveExpectedFrames = res;
    });

    const overlayServer = createServer((socket) => {
      let buf = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        buf += chunk;
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) {
            receivedFrames.push(JSON.parse(line));
            if (receivedFrames.length >= 4) resolveExpectedFrames();
          }
          idx = buf.indexOf("\n");
        }
      });
    });
    await new Promise((res, rej) => {
      overlayServer.once("error", rej);
      overlayServer.listen(overlaySocketPath, res);
    });
    t.after(() => new Promise((res) => overlayServer.close(() => res())));

    const brokerCalls = [];
    let yieldNextClick = false;
    const guardedPoints = [];
    const runtime = createBrokerComputerUseRuntime({
      brokerSocketPath: "test-socket",
      brokerCapability: "test-authority",
      brokerGeneration: 0,
      overlaySocketPath,
      overlayToken,
      nativeV2Client: {
        available: true,
        shouldGuardTool: () => true,
        async call() {
          return {};
        },
        async beginPointerLease() {
          return null;
        },
        async endPointerLease() {
          return null;
        },
        async guardPointerAction(toolName, _args, expectedPoint, runAction) {
          if (toolName === "left_click") {
            guardedPoints.push(expectedPoint);
            if (yieldNextClick) return { yieldedToHuman: true, result: undefined };
          }
          return { yieldedToHuman: false, result: await runAction() };
        },
        async dispose() {},
      },
      async callBrokerMethod(req) {
        brokerCalls.push(req);
        if (req.params?.method === "get_app_state") {
          return {
            content: [{ type: "text", text: "window tree" }],
            structuredContent: {
              window: { window_id: 1, bounds: [100, 100, 800, 600] },
              elements: [
                {
                  index: 7,
                  role: "button",
                  name: "保存",
                  bounds: [200, 300, 80, 40],
                  sensitive: false,
                },
                {
                  index: 8,
                  role: "password",
                  name: "密码",
                  bounds: [200, 360, 80, 40],
                  sensitive: true,
                },
              ],
            },
          };
        }
        return { content: [{ type: "text", text: "ok" }] };
      },
    });
    t.after(() => runtime.dispose());

    const ctx = {
      sessionId: "s-1",
      runtimeScope: "main",
      workspaceKey: "ws-1",
      clientMode: "desktop-continuous",
      deliveryKind: "desktop-continuous",
    };

    // 1. Visual-only highlight_screen never calls legacy broker and fails closed on remote sessions.
    const highlightRes = await runtime.execute({
      toolName: "highlight_screen",
      arguments: {
        id: "teach-1",
        x: 120,
        y: 180,
        width: 200,
        height: 48,
        style: "teach",
        label: "点这里",
      },
      context: ctx,
    });
    assert.equal(highlightRes.isError, undefined);
    assert.equal(JSON.parse(highlightRes.content[0].text).visualOnly, true);
    assert.equal(brokerCalls.length, 0);

    const remoteHighlight = await runtime.execute({
      toolName: "highlight_screen",
      arguments: { x: 10, y: 10, width: 40, height: 20 },
      context: { ...ctx, remoteSessionId: "ssh-1" },
    });
    assert.equal(remoteHighlight.isError, true);
    assert.equal(JSON.parse(remoteHighlight.content[0].text).code, "permission_denied");

    // 2. get_app_state populates non-sensitive element bounds; left_click resolves screen center (240, 320).
    await runtime.execute({
      toolName: "get_app_state",
      arguments: { app_ref: { name: "Demo" } },
      context: ctx,
    });
    const clickRes = await runtime.execute({
      toolName: "left_click",
      arguments: { target: { type: "element", index: 7 }, app_ref: { name: "Demo" } },
      context: ctx,
    });
    assert.equal(clickRes.isError, undefined);
    assert.deepEqual(guardedPoints[0], [240, 320]);

    const pointer = { type: "element", index: 7 };
    await runtime.execute({
      context: ctx,
      toolName: "left_click_drag",
      arguments: {
        from_target: pointer,
        to: pointer,
      },
    });
    await runtime.execute({
      context: ctx,
      toolName: "scroll",
      arguments: {
        target: pointer,
        scroll_direction: "down",
      },
    });
    await gotFrames;
    assert.ok(receivedFrames.every((f) => f.sessionId === "s-1"));
    assert.ok(!JSON.stringify(receivedFrames).includes("保存"));
    assert.equal(receivedFrames[2].events[0].kind, "dragPath");
    assert.equal(receivedFrames[2].events[0].label, "拖动");
    assert.equal(receivedFrames[3].events[0].kind, "cursorMove");
    assert.equal(receivedFrames[3].events[0].label, "向下滚动");
    assert.equal(receivedFrames[0].token, overlayToken);
    assert.equal(receivedFrames[0].events[0].kind, "highlightBox");
    assert.equal(receivedFrames[1].events[0].kind, "cursorMove");
    assert.equal(receivedFrames[1].events[0].x, 240);
    assert.equal(receivedFrames[1].events[0].y, 320);
    assert.equal(receivedFrames[1].events[1].kind, "clickRipple");

    // 3. When Human-Yield triggers, left_click aborts BEFORE dispatching to broker!
    const callsBeforeYield = brokerCalls.length;
    yieldNextClick = true;
    const yieldedRes = await runtime.execute({
      toolName: "left_click",
      arguments: { target: { type: "element", index: 7 }, app_ref: { name: "Demo" } },
      context: ctx,
    });
    assert.equal(yieldedRes.isError, true);
    const yieldedPayload = JSON.parse(yieldedRes.content[0].text);
    assert.equal(yieldedPayload.code, "controller_busy");
    assert.equal(yieldedPayload.dispatch_status, "not_sent");
    assert.equal(brokerCalls.length, callsBeforeYield);
  },
);
