import assert from "node:assert/strict";
import test from "node:test";
import { compareScreenshot } from "../../../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/context-guard.mjs";
import { createBrokerComputerUseRuntime } from "../../lcode-cua/src/broker/runtime.js";

function makeShotState(stateId, overrides = {}) {
  return {
    state_id: stateId,
    app: { pid: 500, ...overrides.app },
    window: {
      window_id: 21,
      bounds: [100, 120, 800, 600],
      window_id_fallback: false,
      ...overrides.window,
    },
    screenshot_blank: overrides.screenshot_blank ?? false,
  };
}

test("P3 shared CUA: visual stability helper stays strictly opt-in and never triggers implicit waits or extra screenshots", () => {
  const hints = [];
  const emit = (payload) => hints.push(JSON.parse(payload));
  const binding = {};
  const frameA = Buffer.from("png-bytes-frame-A");
  const frameB = Buffer.from("png-bytes-frame-B");

  // 默认未显式传 compareWithPrevious 时绝不记录也不输出任何视觉提示。
  compareScreenshot(binding, makeShotState("s1"), frameA, undefined, emit);
  compareScreenshot(binding, makeShotState("s2"), frameA, { compareWithPrevious: false }, emit);
  assert.equal(hints.length, 0);
  assert.equal(binding.visual, undefined);

  // 显式开启 compareWithPrevious: true 后，仅在两次独立 state_id 且同窗口同尺寸时输出提示。
  compareScreenshot(binding, makeShotState("s3"), frameA, { compareWithPrevious: true }, emit);
  assert.equal(hints.length, 0, "first explicit screenshot has no baseline yet");

  compareScreenshot(binding, makeShotState("s3"), frameA, { compareWithPrevious: true }, emit);
  assert.equal(hints.length, 0, "same state_id must not emit duplicate hint");

  compareScreenshot(binding, makeShotState("s4"), frameA, { compareWithPrevious: true }, emit);
  assert.deepEqual(hints, [{ type: "lcode_cua_visual_hint", sameBytes: true }]);

  compareScreenshot(binding, makeShotState("s5"), frameB, { compareWithPrevious: true }, emit);
  assert.deepEqual(hints, [
    { type: "lcode_cua_visual_hint", sameBytes: true },
    { type: "lcode_cua_visual_hint", sameBytes: false },
  ]);

  // 空白帧、fallback 窗口、尺寸变化或下一次关闭 compareWithPrevious 时必须安全忽略并清空基线。
  compareScreenshot(
    binding,
    makeShotState("s6", { screenshot_blank: true }),
    frameB,
    { compareWithPrevious: true },
    emit,
  );
  assert.equal(binding.visual, undefined);
  assert.equal(hints.length, 2);

  compareScreenshot(binding, makeShotState("s7"), frameA, { compareWithPrevious: true }, emit);
  compareScreenshot(
    binding,
    makeShotState("s8", { window: { window_id: 21, bounds: [100, 120, 900, 600] } }),
    frameA,
    { compareWithPrevious: true },
    emit,
  );
  assert.equal(hints.length, 2, "resized window must not compare against stale dimensions");

  compareScreenshot(
    binding,
    makeShotState("s9", {
      window: { window_id: 21, bounds: [100, 120, 900, 600], window_id_fallback: true },
    }),
    frameA,
    { compareWithPrevious: true },
    emit,
  );
  assert.equal(hints.length, 2, "fallback window id must never emit visual hints");
});

test("P3 shared CUA (A11): legacy Helper fails closed on unsupported new capabilities while preserving normal operations", async () => {
  const executeCalls = [];
  const broker = createBrokerComputerUseRuntime({
    brokerSocketPath: "fixture-legacy-helper",
    brokerCapability: "cap-legacy",
    brokerGeneration: 1,
    async callBrokerMethod(req) {
      if (req.method === "broker_info") {
        // 模拟旧版 Helper：不包含 pointerContext / pasteTarget / richPaste / interrupt。
        return { pid: 88, bundleId: null, features: [] };
      }
      executeCalls.push(req.params);
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, method: req.params?.method }) }],
        isError: false,
      };
    },
  });

  const localCtx = {
    runtimeScope: "main",
    sessionId: "sess-legacy-1",
    workspaceKey: "/local/project",
    clientMode: "desktop-continuous",
    deliveryKind: "desktop-continuous",
  };

  // 1. 旧版 Helper 缺少 pointerContext：拒绝 pointer_only，且绝不降级成普通 get_app_state 整屏读取。
  const pointerRes = await broker.execute({
    toolName: "get_app_state",
    arguments: {
      app_ref: { pid: 400, window_id: 10 },
      pointer_only: true,
      include_screenshot: false,
      tree_shown_to_model: false,
    },
    context: localCtx,
  });
  assert.equal(pointerRes.isError, true);
  assert.equal(executeCalls.length, 0);

  // 2. 旧版 Helper 缺少 pasteTarget：拒绝带显式 target 的粘贴，绝不悄悄去掉 target 往焦点乱贴。
  const targetedPasteRes = await broker.execute({
    toolName: "paste",
    arguments: { text: "hello", target: { type: "element", index: 3 } },
    context: localCtx,
  });
  assert.equal(targetedPasteRes.isError, true);
  assert.equal(executeCalls.length, 0);

  // 3. 旧版 Helper 缺少 richPaste：拒绝 html/md 富文本粘贴，绝不悄悄改成纯文本。
  const richPasteRes = await broker.execute({
    toolName: "paste",
    arguments: { text: "<b>hi</b>", format: "html" },
    context: localCtx,
  });
  assert.equal(richPasteRes.isError, true);
  assert.equal(executeCalls.length, 0);

  // 4. 旧版 Helper 缺少 interrupt：拒绝不可中断的长按/连按。
  const longKeyRes = await broker.execute({
    toolName: "key",
    arguments: { key: "Down", repeat: 5 },
    context: localCtx,
  });
  assert.equal(longKeyRes.isError, true);
  assert.equal(executeCalls.length, 0);

  // 5. 普通基础操作（普通 get_app_state、单次点击、纯文本无 target 粘贴）仍正常放行，不破坏原会话。
  const ordinaryClick = await broker.execute({
    toolName: "left_click",
    arguments: { app_ref: { pid: 400, window_id: 10 }, target: { type: "element", index: 1 } },
    context: localCtx,
  });
  assert.equal(ordinaryClick.isError, false);

  const plainPaste = await broker.execute({
    toolName: "paste",
    arguments: { text: "plain-text" },
    context: localCtx,
  });
  assert.equal(plainPaste.isError, false);
  assert.deepEqual(
    executeCalls.map((c) => c.method),
    ["left_click", "paste"],
  );
});
