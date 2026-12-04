import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.ts";

const validTokenJson = (email = "user@example.test", expiry = "2030-01-01T00:00:00Z") =>
  JSON.stringify({
    token: {
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      expiry,
    },
    auth_method: "consumer",
    id_token_email: email,
  });

test("readStoredIdentity distinguishes transient unknown keyring failures from confirmed missing sign-in", async () => {
  const signin = await loadPatchedVendor("agy-cli/signin.mjs");

  // macOS locked keychain (non-44 exit code) -> unknown, not missing
  const locked = await signin.readStoredIdentity({
    platform: "darwin",
    home: null,
    env: {},
    exec: async () => ({ code: 36, stdout: "" }),
  });
  assert.deepEqual(locked, { state: "unknown", email: "" });

  // macOS timed-out security command -> unknown
  const timedOut = await signin.readStoredIdentity({
    platform: "darwin",
    home: null,
    env: {},
    exec: async () => ({ code: -1, stdout: "" }),
  });
  assert.deepEqual(timedOut, { state: "unknown", email: "" });

  // macOS errSecItemNotFound (44) -> confirmed missing
  const missingMac = await signin.readStoredIdentity({
    platform: "darwin",
    home: null,
    env: {},
    exec: async () => ({ code: 44, stdout: "" }),
  });
  assert.deepEqual(missingMac, { state: "missing", email: "" });

  // Windows ERROR -> unknown, MISSING -> confirmed missing
  const winErr = await signin.readStoredIdentity({
    platform: "win32",
    home: null,
    env: {},
    exec: async () => ({ code: 0, stdout: "ERROR 5" }),
  });
  assert.deepEqual(winErr, { state: "unknown", email: "" });

  const winMissing = await signin.readStoredIdentity({
    platform: "win32",
    home: null,
    env: {},
    exec: async () => ({ code: 0, stdout: "MISSING" }),
  });
  assert.deepEqual(winMissing, { state: "missing", email: "" });

  // Valid token -> present with email
  const present = await signin.readStoredIdentity({
    platform: "darwin",
    home: null,
    env: {},
    exec: async () => ({ code: 0, stdout: validTokenJson("ok@example.test") }),
  });
  assert.deepEqual(present, { state: "present", email: "ok@example.test" });
});

test("createUsageReader does not mark expired or noteDead on silent timeout when token is expired, and manual printOnly clears shared held backoff", async () => {
  const signin = await loadPatchedVendor("agy-cli/signin.mjs");
  const usage = await loadPatchedVendor("agy-cli/usage.mjs");
  signin.forgetStoredSignIn({ dead: true });

  let clock = 1_000_000;
  let calls = 0;
  let mode = "silent-timeout";
  const expiredStored = {
    state: "present",
    fp: "fp-silent-timeout",
    canRenew: true,
    expiresAt: clock - 10_000,
    expired: true,
  };

  const read = usage.createUsageReader(() => "agy", {
    now: () => clock,
    signIn: async () => expiredStored,
    query: async (_agy, options) => {
      calls++;
      if (mode === "silent-timeout") {
        throw Object.assign(new Error("agy usage query timed out."), {
          kind: "timeout",
          output: "I1204 17:13:16.000 12345 cache.go:1] warming cache\n",
        });
      }
      if (mode === "signin-timeout") {
        throw Object.assign(new Error("agy usage query timed out."), {
          kind: "timeout",
          output: "Please open https://accounts.google.com/o/oauth2/auth to sign in",
        });
      }
      return {
        windows: [{ id: "w", name: options.printOnly ? "manual" : "bg", usedPercent: 10 }],
      };
    },
  });

  // 1. Background printOnly=false hits silent timeout while stored.expired=true:
  //    must NOT return expired and must NOT poison dead set.
  const first = await read({ printOnly: false });
  assert.equal(first.signIn, "kept");
  assert.equal(signin.isDead(expiredStored), false);
  assert.equal(calls, 1);

  // 2. Immediately within 60s backoff, background read hits held without invoking query.
  clock += 10_000;
  const heldHit = await read({ printOnly: false });
  assert.equal(heldHit.signIn, "kept");
  assert.equal(calls, 1);

  // 3. Manual refresh (printOnly=true) bypasses held, succeeds, and clears shared held backoff.
  mode = "ok";
  const manual = await read({ printOnly: true });
  assert.equal(manual.signIn, "kept");
  assert.equal(manual.windows[0].name, "manual");
  assert.equal(calls, 2);

  // 4. Subsequent background read (printOnly=false) immediately runs instead of staying stuck in held!
  clock += 5_000;
  const bgRecovered = await read({ printOnly: false });
  assert.equal(bgRecovered.signIn, "kept");
  assert.equal(bgRecovered.windows[0].name, "bg");
  assert.equal(calls, 3);

  // 5. After a single transient failure, backoff expires at 60s (not 10 minutes).
  mode = "silent-timeout";
  await read({ printOnly: false });
  assert.equal(calls, 4);
  clock += 61_000;
  mode = "ok";
  const afterBackoff = await read({ printOnly: false });
  assert.equal(afterBackoff.windows[0].name, "bg");
  assert.equal(calls, 5);

  // 6. Timeout with explicit sign-in prompt while expired DOES return expired and noteDead.
  mode = "signin-timeout";
  const realExpired = await read({ printOnly: true });
  assert.equal(realExpired.signIn, "expired");
  assert.equal(calls, 6);
  const blocked = await read({ printOnly: false });
  assert.equal(blocked.signIn, "expired");
  assert.equal(calls, 6);
  signin.forgetStoredSignIn({ dead: true });
});
