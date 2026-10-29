import assert from "node:assert/strict";
import test from "node:test";
import { resolveMacAppSigningPolicy, signMacExecutable } from "./macos-code-signing.mjs";

test("正式和 Preview 默认离线 ad-hoc；显式证书模式缺少身份时拒绝", () => {
  assert.deepEqual(resolveMacAppSigningPolicy({}), {
    identity: "-",
    hardenedRuntime: false,
    requireAdhoc: true,
  });
  assert.equal(
    resolveMacAppSigningPolicy({ LCODE_ENABLE_MAC_SIGN: "0", CSC_NAME: "fixture certificate" })
      .identity,
    "-",
  );
  assert.throws(
    () => resolveMacAppSigningPolicy({ LCODE_ENABLE_MAC_SIGN: "1" }),
    /signing identity/u,
  );
  assert.throws(
    () =>
      resolveMacAppSigningPolicy({
        LCODE_ENABLE_MAC_SIGN: "1",
        CSC_NAME: "Developer ID Application: ",
      }),
    /signing identity/u,
  );
  assert.equal(
    resolveMacAppSigningPolicy({
      LCODE_ENABLE_MAC_SIGN: "1",
      LCODE_CODESIGN_IDENTITY: "  ",
      CSC_NAME: "Fixture",
    }).identity,
    "Fixture",
  );
  assert.deepEqual(
    resolveMacAppSigningPolicy({
      LCODE_ENABLE_MAC_SIGN: "1",
      APPLE_SIGNING_IDENTITY: " Developer ID Application: Fixture (TEST) ",
    }),
    { identity: "Fixture (TEST)", hardenedRuntime: true, requireAdhoc: false },
  );
});

test("SEA sealing uses offline ad-hoc signing and verifies before accepting the executable", async () => {
  const calls = [];
  await signMacExecutable("fixture-helper", {
    run: async (...args) => {
      calls.push(args);
    },
  });
  assert.deepEqual(calls, [
    ["/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", "fixture-helper"]],
    ["/usr/bin/codesign", ["--verify", "--strict", "fixture-helper"]],
  ]);
});

test("a failed local seal or verification rejects without assuming Developer ID or Gatekeeper", async () => {
  for (const failureIndex of [0, 1]) {
    let count = 0;
    await assert.rejects(
      signMacExecutable("fixture-helper", {
        run: async () => {
          if (count++ === failureIndex) throw new Error("fixture seal failed");
        },
      }),
      /fixture seal failed/,
    );
    assert.equal(count, failureIndex + 1);
  }
});
