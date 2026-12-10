import assert from "node:assert/strict";
import test from "node:test";
import { createHostFatalErrorDiagnostic } from "./hostFatalErrorDiagnostic.js";

test("FatalError retains locating stacks, runtime identity, heap spaces and resource statistics", () => {
  const diagnostic = createHostFatalErrorDiagnostic(
    "FatalError",
    "v8::ArrayBuffer::NewBackingStore",
    JSON.stringify({
      header: {
        reportVersion: 3,
        processId: 42,
        threadId: 0,
        event: "Allocation failed - JavaScript heap out of memory",
        trigger: "FatalError",
        dumpEventTime: "2026-10-29T01:00:00Z",
        nodejsVersion: "v24.21.0",
        arch: "arm64",
        platform: "darwin",
        componentVersions: { node: "24.21.0", v8: "fixture-v8", electron: "fixture-electron" },
      },
      javascriptStack: { message: "allocation failed", stack: ["at fixture (fixture.js:1:2)"] },
      nativeStack: [{ pc: "0x1234", symbol: "v8::FatalProcessOutOfMemory" }],
      javascriptHeap: {
        totalMemory: 32000,
        usedMemory: 31000,
        externalMemory: 0,
        heapSpaces: { old_space: { memorySize: 30000, used: 29000 } },
      },
      resourceUsage: { maxRss: 120000, userCpuSeconds: 0.5 },
    }),
  );
  assert.equal(diagnostic.reportStatus, "parsed");
  assert.equal(diagnostic.truncated, false);
  assert.equal(diagnostic.location, "v8::ArrayBuffer::NewBackingStore");
  assert.equal(diagnostic.header?.threadId, 0);
  assert.equal(diagnostic.header?.platform, "darwin");
  assert.equal(diagnostic.header?.componentVersions?.electron, "fixture-electron");
  assert.deepEqual(diagnostic.javascriptStack?.stack, ["at fixture (fixture.js:1:2)"]);
  assert.deepEqual(diagnostic.nativeStack, [
    { pc: "0x1234", symbol: "v8::FatalProcessOutOfMemory" },
  ]);
  assert.equal(diagnostic.javascriptHeap?.externalMemory, 0);
  assert.deepEqual(diagnostic.javascriptHeap?.heapSpaces, {
    old_space: { memorySize: 30000, used: 29000 },
  });
  assert.equal(diagnostic.resourceUsage?.maxRss, 120000);
});

test("FatalError excludes environment, command line, paths, networking and unrecognized fields", () => {
  const secret = "fixture-sensitive-value";
  const diagnostic = createHostFatalErrorDiagnostic(
    "FatalError",
    "fixture-location",
    JSON.stringify({
      header: {
        processId: 42,
        commandLine: [secret],
        cwd: secret,
        hostname: secret,
        componentVersions: { node: "24.21.0", injected: secret },
        unexpected: secret,
      },
      environmentVariables: { API_KEY: secret },
      javascriptStack: { message: "fixture failure", stack: [], errorProperties: { secret } },
      nativeStack: [{ pc: "0x1234", symbol: "fixture", secret }],
      javascriptHeap: { totalMemory: 32, secret, nested: { secret } },
      resourceUsage: { maxRss: 42, secret },
      libuv: [{ remoteEndpoint: secret }],
      workers: [{ environmentVariables: { API_KEY: secret } }],
      sharedObjects: [secret],
      unexpected: secret,
    }),
  );
  assert.ok(!JSON.stringify(diagnostic).includes(secret));
  assert.equal(diagnostic.header?.processId, 42);
  assert.equal(diagnostic.resourceUsage?.maxRss, 42);
});

test("FatalError handles malformed, empty, non-object and oversized reports without raw fallback", () => {
  for (const report of ["", "not-json fixture-sensitive-value", "null", "[]", '"fixture"']) {
    const diagnostic = createHostFatalErrorDiagnostic("FatalError", "fixture-location", report);
    assert.equal(diagnostic.reportStatus, "invalid");
    assert.equal(diagnostic.type, "FatalError");
    assert.equal(diagnostic.reportByteLength, Buffer.byteLength(report));
    assert.ok(!JSON.stringify(diagnostic).includes("fixture-sensitive-value"));
  }
  const oversized = createHostFatalErrorDiagnostic(
    "FatalError",
    "fixture-location",
    "x".repeat(4 * 1024 * 1024 + 1),
  );
  assert.equal(oversized.reportStatus, "oversized");
  assert.equal(oversized.truncated, true);
});

test("FatalError bounds fields, frame counts and statistics and marks truncation", () => {
  const longText = "x".repeat(100_000);
  const diagnostic = createHostFatalErrorDiagnostic(
    "FatalError",
    longText,
    JSON.stringify({
      header: { event: longText },
      javascriptStack: { message: longText, stack: Array(200).fill(longText.slice(0, 200)) },
      nativeStack: Array(200).fill({ pc: "0x1234", symbol: "native fixture" }),
      resourceUsage: Object.fromEntries(Array.from({ length: 200 }, (_, i) => ["metric" + i, i])),
    }),
  );
  assert.equal(diagnostic.reportStatus, "parsed");
  assert.equal(diagnostic.truncated, true);
  assert.ok(diagnostic.location.length <= 4096);
  assert.ok((diagnostic.javascriptStack?.stack?.length ?? 0) <= 128);
  assert.ok((diagnostic.nativeStack?.length ?? 0) <= 128);
  assert.ok(Object.keys(diagnostic.resourceUsage ?? {}).length <= 64);
  assert.ok(JSON.stringify(diagnostic).length < 100_000);
});

test("FatalError tolerates missing or wrong-shaped sections and preserves useful siblings", () => {
  const diagnostic = createHostFatalErrorDiagnostic(
    "FatalError",
    "fixture-location",
    JSON.stringify({
      header: [],
      javascriptStack: { stack: [null, "valid frame", 42] },
      nativeStack: [null, 42, { pc: "0x1", symbol: "valid frame" }],
      javascriptHeap: { totalMemory: 0, heapSpaces: null },
      resourceUsage: { maxRss: 0, invalid: "NaN" },
    }),
  );
  assert.equal(diagnostic.reportStatus, "parsed");
  assert.deepEqual(diagnostic.javascriptStack?.stack, ["valid frame"]);
  assert.deepEqual(diagnostic.nativeStack, [{ pc: "0x1", symbol: "valid frame" }]);
  assert.equal(diagnostic.javascriptHeap?.totalMemory, 0);
  assert.equal(diagnostic.resourceUsage?.maxRss, 0);
});
