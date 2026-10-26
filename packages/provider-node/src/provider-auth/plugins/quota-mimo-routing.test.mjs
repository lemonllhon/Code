import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { applyProviderCompatibility } from "./vendor-compatibility-patch.mjs";

const source = await readFile(new URL("../vendor/mimo/index.mjs.source", import.meta.url), "utf8");

test("MiMo quota output reads the original billing-path owner without modifying inference", () => {
  const patched = applyProviderCompatibility("mimo/index.mjs", source);
  assert.match(patched, /quotaBillingPath: tokenRoute \? "token-plan" : "app"/u);
  assert.match(patched, /onPlan\.get\(String\(a\?\.creds\.userId \?\? ""\)\)/u);
  assert.match(patched, /Date\.now\(\) - since < TP_LIFE/u);
  assert.match(patched, /window\.name === "7 days"/u);
  assert.match(patched, /kind: "informational"/u);
  const normalized = source.replaceAll("\r\n", "\n");
  const originalFetch = normalized.slice(
    normalized.indexOf("          async fetch(input, init = {})"),
  );
  assert.ok(patched.endsWith(originalFetch), "quota projection must preserve inference bytes");
});

test("MiMo quota compatibility patch rejects a changed pinned hook", () => {
  assert.throws(
    () =>
      applyProviderCompatibility(
        "mimo/index.mjs",
        source.replace("      usage,", "      changedUsage,"),
      ),
    /Pinned provider compatibility patch no longer matches/u,
  );
});
