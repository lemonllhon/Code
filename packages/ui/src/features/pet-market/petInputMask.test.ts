import assert from "node:assert/strict";
import test from "node:test";
import { createPetAlphaRegions } from "./petInputMask.js";

test("透明顶部/左右边距不进入命中，当前与挥手帧并集保留所有可见像素", () => {
  const width = 8 * 32,
    height = 9 * 36;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (const [row, frame, x, y] of [
    [0, 0, 12, 18],
    [0, 4, 15, 20],
    [3, 1, 19, 13],
  ] as const) {
    pixels[((row * 36 + y) * width + frame * 32 + x) * 4 + 3] = 255;
  }
  const regions = createPetAlphaRegions(pixels, width, height, 9, [0, 3]);
  const hit = (x: number, y: number) =>
    regions.some((r) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height);
  assert.equal(hit(0.01, 0.01), false);
  assert.equal(hit(0.5, 0.1), false);
  for (const [x, y] of [
    [12, 18],
    [15, 20],
    [19, 13],
  ] as const)
    assert.equal(hit((x + 0.5) / 32, (y + 0.5) / 36), true);
  assert.ok(regions.length <= 255);
});

test("高碎片掩码有界合并，完全透明行不误变成整张精灵命中", () => {
  const width = 8 * 32,
    height = 11 * 36;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < 36; y++)
    for (let x = 0; x < 32; x++) if ((x + y) % 2 === 0) pixels[(y * width + x) * 4 + 3] = 255;
  assert.ok(createPetAlphaRegions(pixels, width, height, 11, [0]).length <= 255);
  assert.deepEqual(createPetAlphaRegions(pixels, width, height, 11, [7]), []);
});
