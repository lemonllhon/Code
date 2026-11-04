import assert from "node:assert/strict";
import test from "node:test";
import { providerRoutingTestGroups } from "./provider-routing-test-groups.mjs";

test("routing verification runs the complete unchanged file set once and isolates timed checks", () => {
  const files = [
    "api-key-dispersed-performance.test.ts",
    "providerAccountCapabilities.test.ts",
    "transport-close.test.ts",
    "oauth.test.ts",
    "ui.test.mjs",
  ];
  const groups = providerRoutingTestGroups(files);
  assert.equal(groups[0].concurrency, 1);
  assert.deepEqual(groups[0].files, files.slice(0, 3));
  assert.equal(groups[1].concurrency, 4);
  assert.deepEqual(groups.flatMap((group) => group.files).sort(), [...files].sort());
  assert.equal(new Set(groups.flatMap((group) => group.files)).size, files.length);
  assert.deepEqual(providerRoutingTestGroups(files, true), [
    { label: "serial", concurrency: 1, files },
  ]);
});
