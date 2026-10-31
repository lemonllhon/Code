import assert from "node:assert/strict";
import test from "node:test";
import { Jimp } from "jimp";
import { prepareJimpImageForModel } from "./jimp-compression.js";

const image = new Jimp({ width: 2400, height: 80, color: 0xffffffff });
let seed = 7;
for (let index = 0; index < image.bitmap.data.length; index += 4) {
  for (let channel = 0; channel < 3; channel++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    image.bitmap.data[index + channel] = seed >>> 24;
  }
}
const png = await image.getBuffer("image/png");
const request = {
  data: png,
  mediaType: "image/png",
  maxDimension: 2400,
  maxRawBytes: 80_000,
  maxBase64Bytes: 110_000,
};

test("CUA 质量压缩保留真实宽高，普通模型图片仍能缩放", async () => {
  const result = await prepareJimpImageForModel({ ...request, preserveDimensions: true });
  const decoded = await Jimp.read(Buffer.from(result.data));
  assert.equal(decoded.bitmap.width, 2400);
  assert.equal(decoded.bitmap.height, 80);
  assert.equal(result.resized, false);
  assert.ok(result.data.byteLength <= request.maxRawBytes);
  const ordinary = await prepareJimpImageForModel({ ...request, maxDimension: 1200 });
  assert.ok(ordinary.width! <= 1200);
  assert.equal(ordinary.resized, true);
});

test("保持尺寸无法满足预算或边长时明确失败，不静默缩小坐标系", async () => {
  await assert.rejects(
    prepareJimpImageForModel({
      ...request,
      preserveDimensions: true,
      maxRawBytes: 1024,
      maxBase64Bytes: 1400,
    }),
    /Unable to compress/,
  );
  await assert.rejects(
    prepareJimpImageForModel({ ...request, preserveDimensions: true, maxDimension: 1200 }),
    /Unable to compress/,
  );
});
