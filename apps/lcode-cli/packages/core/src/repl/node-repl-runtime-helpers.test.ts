import assert from "node:assert/strict";
import test from "node:test";
import { stringifyReplResult } from "./node-repl-runtime-helpers.js";

test("组合截图中的二进制使用有界摘要，保留文本和原始字节", () => {
  const screenshot = new Uint8Array(3 * 1024 * 1024).fill(7);
  const result = stringifyReplResult({
    state: "fixture state",
    screenshot,
    nested: [Buffer.from("fixture")],
  });
  assert.ok(result && result.length < 3000);
  const parsed = JSON.parse(result);
  assert.equal(parsed.state, "fixture state");
  assert.match(parsed.screenshot, /Uint8Array/);
  assert.match(parsed.nested[0], /Buffer/);
  assert.equal(screenshot.byteLength, 3 * 1024 * 1024);
  assert.equal(screenshot.at(-1), 7);
});

test("普通 JSON 值、顶层图片及跨 realm 图片保持可读", async () => {
  const { runInNewContext } = await import("node:vm");
  assert.equal(stringifyReplResult(undefined), undefined);
  assert.equal(stringifyReplResult("text"), "text");
  assert.deepEqual(JSON.parse(stringifyReplResult({ values: [1, true, null] })!), {
    values: [1, true, null],
  });
  assert.match(stringifyReplResult(new Uint8Array([1, 2]))!, /Uint8Array/);
  assert.ok(
    stringifyReplResult(runInNewContext("({screenshot:new Uint8Array(200000)})"))!.length < 2000,
  );
});
