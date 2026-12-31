import assert from "node:assert/strict";
import test from "node:test";
import { mintBrokerSocketPath } from "./broker.js";
import { createOverlayEmitter } from "./overlay-emitter.js";

test("background semantic controls suppress overlay events from that observation only", (t) => {
  // emit() 同步报告是否提交了视觉帧，不需要连接实际桌面或启动屏幕浮层。
  const overlay = createOverlayEmitter({ socketPath: mintBrokerSocketPath(), token: "fixture" });
  t.after(() => overlay.dispose());
  const context = { workspaceKey: "test", sessionId: "s", turnId: "t" };
  const args = {
    target: { type: "element", index: 7 },
    app_ref: { pid: 21, window_id: 3 },
    strategy: "a11y",
  };
  function observe(active, focused) {
    overlay.recordObservation(context, {
      structuredContent: {
        app: { pid: 21, active },
        window: { window_id: 3, focused, bounds: [0, 0, 400, 300] },
        elements: [{ index: 7, bounds: [0, 0, 20, 40] }],
      },
    });
  }
  for (const [active, focused] of [
    [false, true],
    [true, false],
    [false, false],
  ]) {
    observe(active, focused);
    for (const method of ["left_click", "scroll", "type", "set_value"]) {
      const feedback = overlay.prepareFeedback(method, args, context);
      assert.deepEqual(feedback.point, [10, 20]);
      assert.equal(feedback.emit(), false, method);
    }
    const pending = overlay.prepareFeedback("left_click", { ...args, target: 7 }, context);
    const physical = overlay.prepareFeedback("left_click", { ...args, strategy: "event" }, context);
    assert.deepEqual(physical.point, [10, 20]);
    assert.equal(physical.emit(), true);
    observe(true, true);
    assert.equal(pending.emit(), false);
    const foreground = overlay.prepareFeedback("left_click", args, context);
    observe(false, false);
    assert.equal(foreground.emit(), true);
  }
  observe(undefined, undefined);
  assert.equal(overlay.prepareFeedback("left_click", args, context).emit(), true);
});
