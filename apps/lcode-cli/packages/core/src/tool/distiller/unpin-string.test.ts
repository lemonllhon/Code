import assert from "node:assert/strict";
import test from "node:test";
import v8 from "node:v8";
import vm from "node:vm";
import { selectMemoryExcerpt } from "../../memory/recall/excerpt.js";
import { formatPersistedOutputEnvelope } from "../result-persistence-format.js";
import { truncateUtf8AndCloseCodeFences } from "./ansi-clean.js";

v8.setFlagsFromString("--expose_gc");
const forceGc = vm.runInNewContext("gc") as () => void;

function allocateTransientMegabyteParent(marker: string): {
  excerptFromDistiller: string;
  excerptFromMemory: string;
  excerptFromPersisted: string;
  parentRef: WeakRef<{ payload: string }>;
} {
  // 通过动态拼接在堆上构造 > 2 MiB 的非常量父字符串，再用对象包装观察实际字符串引用及切片行为。
  const bigString = `${marker}:${"x".repeat(1_200_000)}\n## Section\nTarget keyword alpha beta gamma delta epsilon\n${"y".repeat(1_200_000)}`;
  const holder = { payload: bigString };
  const distilled = truncateUtf8AndCloseCodeFences(holder.payload, 240);
  const persisted = formatPersistedOutputEnvelope({
    content: holder.payload,
    formatBytes: (n) => `${n} B`,
    originalBytes: holder.payload.length,
    persistedPath: "/tmp/out.log",
    previewChars: 180,
  });
  const memoryExcerpt = selectMemoryExcerpt(holder.payload, ["alpha", "beta"], 160);
  return {
    excerptFromDistiller: distilled.text,
    excerptFromMemory: memoryExcerpt,
    excerptFromPersisted: persisted,
    parentRef: new WeakRef(holder),
  };
}

test("unpinV8SlicedString detaches excerpts from >=64KiB parent buffers with exact text fidelity", async () => {
  const { unpinV8SlicedString } = await import("./unpin-string.js");
  const big = "prefix_0123456789_" + "A".repeat(100_000) + "_suffix_中文🚀";
  const rawSlice = big.slice(0, 64);
  const detached = unpinV8SlicedString(rawSlice, big.length);
  assert.equal(detached, rawSlice);

  // Small parent or <13 char slice returns as-is without unnecessary Buffer copy
  const small = "hello_world_1234567890";
  assert.equal(unpinV8SlicedString(small.slice(0, 15), small.length), small.slice(0, 15));
  assert.equal(unpinV8SlicedString(big.slice(0, 8), big.length), big.slice(0, 8));

  const run = allocateTransientMegabyteParent("BUILD_HEADER_12345");
  forceGc();
  await new Promise((resolve) => setImmediate(resolve));
  forceGc();

  assert.ok(run.excerptFromDistiller.startsWith("BUILD_HEADER_12345:"));
  assert.ok(run.excerptFromPersisted.includes("BUILD_HEADER_12345:"));
  assert.ok(run.excerptFromMemory.includes("Target keyword alpha beta"));
  assert.equal(run.parentRef.deref(), undefined);
});
