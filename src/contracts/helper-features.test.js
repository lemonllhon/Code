import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getHelperFeatures } from "./helper-features.js";
test("reported helper version matches the package and cannot be mutated", async () => {
  const pkg = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  const { helperVersion, features } = getHelperFeatures({ windowPreview: true, richPaste: true });
  assert.equal(helperVersion, pkg.version);
  assert.deepEqual(features, [
    "interrupt",
    "inputProbe",
    "safeInput",
    "turnTakeover",
    "pasteTarget",
    "pointerContext",
    "richPaste",
    "windowPreview",
  ]);
  assert.notEqual(features, getHelperFeatures().features);
  assert.deepEqual(getHelperFeatures().features, [
    "interrupt",
    "inputProbe",
    "safeInput",
    "turnTakeover",
    "pasteTarget",
    "pointerContext",
  ]);
  assert.ok(getHelperFeatures({ deviceLease: true }).features.includes("deviceLease"));
});
