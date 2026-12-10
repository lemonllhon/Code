import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopPetInputController } from "./desktopPetInput.js";

function windowPort() {
  const shapes: unknown[] = [],
    ignored: unknown[] = [];
  let scale = 1;
  return {
    shapes,
    ignored,
    scale: (value: number) => {
      scale = value;
    },
    getBounds: () => ({ x: 0, y: 0, width: 280 * scale, height: 320 * scale }),
    webContents: { getZoomFactor: () => scale },
    setShape: (regions: unknown) => {
      shapes.push(regions);
    },
    setIgnoreMouseEvents: (value: boolean, options?: unknown) => {
      ignored.push([value, options]);
    },
  };
}
test("原生命中只保留接受的矩形，缩放后重放几何，空范围不调用 setShape([])", () => {
  const window = windowPort(),
    owner = createDesktopPetInputController("win32");
  owner.begin(window);
  owner.update(window, {
    regions: [
      { x: 8, y: 10, width: 100, height: 20 },
      { x: 275, y: 310, width: 40, height: 50 },
    ],
    pointerInside: false,
  });
  assert.deepEqual(window.shapes[0], [
    { x: 8, y: 10, width: 100, height: 20 },
    { x: 275, y: 310, width: 5, height: 10 },
  ]);
  window.scale(2);
  owner.refresh(window);
  assert.deepEqual(window.shapes[1], [
    { x: 16, y: 20, width: 200, height: 40 },
    { x: 550, y: 620, width: 10, height: 20 },
  ]);
  owner.refresh(window);
  assert.equal(window.shapes.length, 2, "相同几何不能重复写入原生形状");
  owner.update(window, { regions: [], pointerInside: true });
  assert.equal(window.shapes.length, 2);
  assert.equal((window.ignored.at(-1) as unknown[])[0], true);
});
test("跨屏 DPI 改变时重放原生形状，同 DPI 移动保持幂等", () => {
  const window = windowPort();
  let dpi = 1;
  const owner = createDesktopPetInputController("win32", () => dpi);
  owner.begin(window);
  owner.update(window, {
    regions: [{ x: 8, y: 10, width: 100, height: 20 }],
    pointerInside: false,
  });
  dpi = 1.5;
  owner.refresh(window);
  assert.equal(window.shapes.length, 2);
  assert.deepEqual(
    window.shapes[0],
    window.shapes[1],
    "Electron 接收 DIP，设备 DPI 由原生 API 转换",
  );
  owner.refresh(window);
  assert.equal(window.shapes.length, 2);
});
test("换绑时暂停命中，保留已呈现形状，收到当前目标范围后恢复", () => {
  const window = windowPort();
  const owner = createDesktopPetInputController("win32");
  const input = { regions: [{ x: 8, y: 10, width: 100, height: 20 }], pointerInside: false };
  owner.begin(window);
  owner.update(window, input);
  owner.pause(window);
  owner.refresh(window);
  assert.equal(window.shapes.length, 1);
  assert.deepEqual(window.ignored.at(-1), [true, undefined]);
  owner.update(window, input);
  assert.deepEqual(window.ignored.at(-1), [false, undefined]);
  assert.equal(window.shapes.length, 1);
});
test("macOS 沿同一投影开启鼠标移动转发，移回气泡恢复命中", () => {
  const window = windowPort(),
    owner = createDesktopPetInputController("darwin");
  owner.begin(window);
  const regions = [{ x: 8, y: 10, width: 100, height: 20 }];
  owner.update(window, { regions, pointerInside: false });
  assert.deepEqual(window.ignored.at(-1), [true, { forward: true }]);
  owner.update(window, { regions, pointerInside: true });
  assert.deepEqual(window.ignored.at(-1), [false, { forward: true }]);
  assert.equal(window.shapes.length, 0);
});
