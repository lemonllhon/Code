import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { probeNativeCuaHelperV2 } from "./native-helper-v2.js";

test("probeNativeCuaHelperV2 gracefully falls back to legacy Helper 1.0.10 when binary is absent", async () => {
  const missing = await probeNativeCuaHelperV2({ binaryPath: "/nonexistent/lcode-cua-native" });
  assert.equal(missing.available, false);
  assert.equal(missing.fallbackToLegacyHelper, true);
  assert.equal(missing.reason, "binary_missing");
});

test("probeNativeCuaHelperV2 verifies compiled Rust lcode-cua-native binary offline when built", async (t) => {
  const exe = process.platform === "win32" ? "lcode-cua-native.exe" : "lcode-cua-native";
  const candidate = resolve(
    import.meta.dirname,
    "../../../../crates/lcode-cua-native/target/debug",
    exe,
  );
  if (!existsSync(candidate)) {
    t.skip("lcode-cua-native debug binary not built yet");
    return;
  }
  const probed = await probeNativeCuaHelperV2({ binaryPath: candidate });
  assert.equal(probed.available, true);
  assert.equal(probed.protocol, "lcode-cua-native/v2");
  assert.equal(probed.fallbackToLegacyHelper, false);
  assert.ok(probed.features.includes("pointerLease"));
  assert.ok(probed.features.includes("humanYield"));
  assert.ok(probed.features.includes("preClickPatchVerify"));
  assert.ok(probed.features.includes("cvSettle"));
  assert.ok(probed.features.includes("ramReplay20s"));
});
