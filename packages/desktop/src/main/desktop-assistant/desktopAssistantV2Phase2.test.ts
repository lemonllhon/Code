import assert from "node:assert/strict";
import test from "node:test";
import { mapCuaToolCallToOverlayEvents } from "./desktopAssistantOverlayMapper.js";

test("V2 Phase 2: maps CUA click, drag, scroll, highlight_screen, show_guide, and clear_overlay to bounded overlay events", () => {
  const clickEvents = mapCuaToolCallToOverlayEvents("left_click", {
    coordinate: [640.4, 320.6],
    label: "保存按钮",
  });
  assert.deepEqual(clickEvents, [
    { kind: "cursorMove", x: 640, y: 321, label: "保存按钮" },
    { kind: "clickRipple", x: 640, y: 321, button: "left", label: "保存按钮" },
  ]);

  const dragEvents = mapCuaToolCallToOverlayEvents("left_click_drag", {
    start_coordinate: [100, 200],
    coordinate: [420, 260],
    label: "拖拽滑块",
  });
  assert.deepEqual(dragEvents, [
    { kind: "dragPath", fromX: 100, fromY: 200, toX: 420, toY: 260, label: "拖拽滑块" },
  ]);

  const teachBox = mapCuaToolCallToOverlayEvents("highlight_screen", {
    id: "teach-1",
    x: 200,
    y: 120,
    width: 140,
    height: 44,
    style: "teach",
    label: "点这里打开设置",
    ttlMs: 4000,
  });
  assert.deepEqual(teachBox, [
    {
      kind: "highlightBox",
      id: "teach-1",
      x: 200,
      y: 120,
      width: 140,
      height: 44,
      style: "teach",
      label: "点这里打开设置",
      ttlMs: 4000,
    },
  ]);

  const guideArrow = mapCuaToolCallToOverlayEvents("show_guide", {
    id: "arr-1",
    fromX: 150,
    fromY: 150,
    toX: 280,
    toY: 220,
    label: "第 1 步",
  });
  assert.deepEqual(guideArrow, [
    {
      kind: "arrowHint",
      id: "arr-1",
      fromX: 150,
      fromY: 150,
      toX: 280,
      toY: 220,
      label: "第 1 步",
    },
  ]);

  assert.deepEqual(mapCuaToolCallToOverlayEvents("clear_overlay", {}), [{ kind: "clear" }]);
  assert.deepEqual(
    mapCuaToolCallToOverlayEvents("highlight_screen", { x: 0, y: 0, width: 0, height: 10 }),
    [],
  );
});
