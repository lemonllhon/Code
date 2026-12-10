import assert from "node:assert/strict";
import test from "node:test";
import {
  PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX,
  PROMPT_TRIGGER_PANEL_GAP_PX,
  PROMPT_TRIGGER_PANEL_PREFERRED_HEIGHT_PX,
  resolvePromptTriggerPanelLayout,
} from "./promptTriggerPanelPosition.js";

test("prefers opening above the anchor when there is enough space (bottom composer)", () => {
  const layout = resolvePromptTriggerPanelLayout({
    anchorRect: { top: 640, bottom: 780, left: 260, right: 860, width: 600, height: 140 },
    viewportWidth: 1280,
    viewportHeight: 800,
    clipBounds: { top: 48, bottom: 800 },
  });

  assert.equal(layout.visible, true);
  assert.equal(layout.side, "top");
  assert.equal(layout.top, null);
  assert.equal(layout.bottom, 800 - (640 - PROMPT_TRIGGER_PANEL_GAP_PX));
  assert.equal(layout.left, 260);
  assert.equal(layout.width, 600);
  assert.equal(
    layout.maxHeight,
    640 - PROMPT_TRIGGER_PANEL_GAP_PX - (48 + PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX),
  );
});

test("flips below the anchor when editing a top message right below workspace header", () => {
  // 复现新建会话首条消息行内编辑：顶部栏 48px + pt-14 (56px) + 模型切换标记约 44px -> 编辑器位于 y=148..276
  const layout = resolvePromptTriggerPanelLayout({
    anchorRect: { top: 148, bottom: 276, left: 420, right: 996, width: 576, height: 128 },
    viewportWidth: 1280,
    viewportHeight: 800,
    clipBounds: { top: 48, bottom: 800 },
  });

  assert.equal(layout.visible, true);
  assert.equal(layout.side, "bottom");
  assert.equal(layout.bottom, null);
  assert.equal(layout.top, 276 + PROMPT_TRIGGER_PANEL_GAP_PX);
  assert.equal(layout.left, 420);
  assert.equal(layout.width, 576);
  assert.equal(
    layout.maxHeight,
    800 - PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX - (276 + PROMPT_TRIGGER_PANEL_GAP_PX),
  );
});

test("keeps bottom placement stable while filtering suggestions near top edge", () => {
  // 不依赖实时面板高度反推方向，连续键入 / -> /re -> /review 期间不会从下方跳回上方。
  const base = {
    anchorRect: { top: 160, bottom: 288, left: 320, right: 896, width: 576, height: 128 },
    viewportWidth: 1280,
    viewportHeight: 760,
    clipBounds: { top: 48, bottom: 760 },
  };
  const layout = resolvePromptTriggerPanelLayout(base);
  assert.equal(layout.side, "bottom");
  assert.ok(160 - PROMPT_TRIGGER_PANEL_GAP_PX - 56 < PROMPT_TRIGGER_PANEL_PREFERRED_HEIGHT_PX);
});

test("stays above and clamps maxHeight for bottom composer in a short landscape viewport", () => {
  const layout = resolvePromptTriggerPanelLayout({
    anchorRect: { top: 240, bottom: 372, left: 200, right: 800, width: 600, height: 132 },
    viewportWidth: 1000,
    viewportHeight: 390,
    clipBounds: { top: 48, bottom: 390 },
  });

  assert.equal(layout.visible, true);
  assert.equal(layout.side, "top");
  assert.equal(
    layout.maxHeight,
    240 - PROMPT_TRIGGER_PANEL_GAP_PX - (48 + PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX),
  );
  // 面板顶边不会越过 header 下的安全边界
  const panelBottomY = 390 - (layout.bottom ?? 0);
  assert.ok(panelBottomY - layout.maxHeight >= 48 + PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX);
});

test("clamps horizontal position and width within narrow mobile viewport margins", () => {
  const layout = resolvePromptTriggerPanelLayout({
    anchorRect: { top: 120, bottom: 248, left: -10, right: 410, width: 420, height: 128 },
    viewportWidth: 390,
    viewportHeight: 800,
    clipBounds: { top: 48, bottom: 800 },
  });

  assert.equal(layout.visible, true);
  assert.equal(layout.left, PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX);
  assert.equal(layout.width, 390 - PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX * 2);
  assert.ok(layout.left + layout.width <= 390 - PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX);
});

test("hides panel when inline edit anchor scrolls completely outside scroll container or is display:none", () => {
  const scrolledAbove = resolvePromptTriggerPanelLayout({
    anchorRect: { top: -100, bottom: 48, left: 200, right: 776, width: 576, height: 148 },
    viewportWidth: 1280,
    viewportHeight: 800,
    clipBounds: { top: 48, bottom: 800 },
  });
  assert.equal(scrolledAbove.visible, false);

  const scrolledBelow = resolvePromptTriggerPanelLayout({
    anchorRect: { top: 800, bottom: 928, left: 200, right: 776, width: 576, height: 128 },
    viewportWidth: 1280,
    viewportHeight: 800,
    clipBounds: { top: 48, bottom: 800 },
  });
  assert.equal(scrolledBelow.visible, false);

  const hiddenAnchor = resolvePromptTriggerPanelLayout({
    anchorRect: { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 },
    viewportWidth: 1280,
    viewportHeight: 800,
    clipBounds: { top: 48, bottom: 800 },
  });
  assert.equal(hiddenAnchor.visible, false);
});
