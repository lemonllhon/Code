import assert from "node:assert/strict";
import test from "node:test";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { NodeKiroImage } from "./kiro-image.mjs";

test("Node image resizing produces actual bounded PNG bytes without modifying the input", async () => {
  const input = PNG.sync.write({ width: 12, height: 8, data: Buffer.alloc(12 * 8 * 4, 180) });
  const original = Buffer.from(input);
  const img = new NodeKiroImage(input, { maxPixels: 1000 });
  assert.deepEqual(await img.metadata(), { width: 12, height: 8, format: "png" });
  const output = Buffer.from(await img.resize(6, 6).png().toBase64(), "base64");
  const decoded = PNG.sync.read(output);
  assert.equal(decoded.width, 6);
  assert.equal(decoded.height, 4);
  assert.deepEqual(input, original);
});
test("image metadata rejects oversized dimensions before decoding pixels", async () => {
  const input = PNG.sync.write({ width: 2, height: 2, data: Buffer.alloc(16) });
  input.writeUInt32BE(100000, 16);
  input.writeUInt32BE(100000, 20);
  await assert.rejects(new NodeKiroImage(input, { maxPixels: 50_000_000 }).metadata(), {
    code: "ERR_IMAGE_TOO_MANY_PIXELS",
  });
});

test("Node JPEG resizing emits JPEG bytes with the requested aspect ratio", async () => {
  const input = jpeg.encode({ width: 16, height: 8, data: Buffer.alloc(16 * 8 * 4, 200) }, 80).data;
  const image = new NodeKiroImage(input, { maxPixels: 1000 });
  assert.deepEqual(await image.metadata(), { width: 16, height: 8, format: "jpeg" });
  const output = Buffer.from(await image.resize(8, 8).jpeg({ quality: 75 }).toBase64(), "base64");
  const decoded = jpeg.decode(output);
  assert.equal(decoded.width, 8);
  assert.equal(decoded.height, 4);
});
