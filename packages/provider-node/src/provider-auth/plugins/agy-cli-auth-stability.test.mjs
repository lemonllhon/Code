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

test("createUsageReader defaults background reads to direct HTTP, avoids transient held lockup, and keeps auth expiry protection", async () => {
  const signin = await loadPatchedVendor("agy-cli/signin.mjs");
  const usage = await loadPatchedVendor("agy-cli/usage.mjs");
  signin.forgetStoredSignIn({ dead: true });

  let clock = 1_000_000;
  let calls = [];
  let mode = "ok";
  let stored = {
    state: "present",
    fp: "fp-valid-unexpired",
    canRenew: true,
    // 距离过期还有 30 分钟（远大于 2 分钟），后台刷新仍应直接走 direct=true 纯 HTTP。
    expiresAt: clock + 30 * 60_000,
    expired: false,
  };

  const read = usage.createUsageReader(() => "agy", {
    now: () => clock,
    signIn: async () => stored,
    query: async (_agy, options) => {
      calls.push({ printOnly: options.printOnly, direct: options.direct });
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
      if (mode === "auth-error") {
        throw Object.assign(new Error("agy usage needs authentication."), {
          kind: "auth",
        });
      }
      return {
        windows: [{ id: "w", name: options.printOnly ? "manual" : "bg", usedPercent: 10 }],
      };
    },
  });

  // 1. 本地 token 未临期时，后台刷新默认 direct=true，手动刷新保持 direct=false。
  const bgValid = await read({ printOnly: false });
  assert.equal(bgValid.signIn, "kept");
  assert.equal(bgValid.windows[0].name, "bg");
  const manualValid = await read({ printOnly: true });
  assert.equal(manualValid.windows[0].name, "manual");
  assert.deepEqual(calls, [
    { printOnly: false, direct: true },
    { printOnly: true, direct: false },
  ]);

  // 2. 过期凭据遇到静默超时：不标 expired、不 noteDead，且不写隐藏 60s held 墙；
  //    紧接着手动 printOnly 瞬态超时也不会叠加或放大后台冷却，Host 1s 后即可真实恢复。
  stored = {
    state: "present",
    fp: "fp-silent-timeout",
    canRenew: true,
    expiresAt: clock - 10_000,
    expired: true,
  };
  mode = "silent-timeout";
  const firstFail = await read({ printOnly: false });
  assert.equal(firstFail.signIn, "kept");
  assert.equal(signin.isDead(stored), false);
  const manualFail = await read({ printOnly: true });
  assert.equal(manualFail.signIn, "kept");
  assert.equal(signin.isDead(stored), false);
  assert.equal(calls.length, 4);

  // 仅推进 1 秒（对应 ProviderAccountQuotas 首次退避），后台读取必须真实执行并立刻恢复。
  clock += 1_000;
  mode = "ok";
  const fastRecovered = await read({ printOnly: false });
  assert.equal(fastRecovered.signIn, "kept");
  assert.equal(fastRecovered.windows[0].name, "bg");
  assert.equal(calls.length, 5);

  // 3. 明确带登录提示词的超时（且 token 已过期）仍标记 expired 并 noteDead 阻断后续后台轮询。
  mode = "signin-timeout";
  const realExpired = await read({ printOnly: true });
  assert.equal(realExpired.signIn, "expired");
  assert.equal(signin.isDead(stored), true);
  assert.equal(calls.length, 6);
  const blocked = await read({ printOnly: false });
  assert.equal(blocked.signIn, "expired");
  assert.equal(calls.length, 6);

  // 4. 非 present (unknown) 凭据遇到显式认证错误仍受 held 保护，手动 printOnly 成功后清零。
  stored = { state: "unknown" };
  mode = "auth-error";
  const unknownAuth = await read({ printOnly: false });
  assert.equal(unknownAuth.signIn, "expired");
  assert.equal(calls.length, 7);
  clock += 10_000;
  const unknownHeld = await read({ printOnly: false });
  assert.equal(unknownHeld.signIn, "expired");
  assert.equal(calls.length, 7);
  mode = "ok";
  const manualCleared = await read({ printOnly: true });
  assert.equal(manualCleared.signIn, "renewed");
  assert.equal(calls.length, 8);
  const bgAfterManual = await read({ printOnly: false });
  assert.equal(bgAfterManual.signIn, "kept");
  assert.equal(calls.length, 9);

  signin.forgetStoredSignIn({ dead: true });
});

test("readQuotaDirect retries 401 with one in-memory refresh, propagates invalid_grant auth, and projects 403 account issues", async () => {
  const usage = await loadPatchedVendor("agy-cli/usage.mjs");
  const baseToken = {
    token: {
      access_token: "stale-access",
      refresh_token: "valid-refresh",
      expiry: "2030-01-01T00:00:00Z",
    },
    auth_method: "consumer",
  };

  // 1. 本地未过期 access_token 遇到 401 -> 内存刷新一次并重试成功。
  const seenAuth = [];
  let loadCalls = 0;
  const data = await usage.readQuotaDirect({
    version: "1.5.20",
    deadline: Date.now() + 10_000,
    stored: async () => baseToken,
    fetch: async (url, init) => {
      if (String(url).includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "renewed-access" }), { status: 200 });
      }
      seenAuth.push(init.headers.Authorization);
      if (String(url).endsWith(":loadCodeAssist")) {
        loadCalls += 1;
        if (loadCalls === 1) return new Response("unauthorized", { status: 401 });
        return new Response(JSON.stringify({ cloudaicompanionProject: "proj-1" }), { status: 200 });
      }
      return new Response(JSON.stringify({ groups: [] }), { status: 200 });
    },
  });
  assert.deepEqual(data, { groups: [] });
  assert.deepEqual(seenAuth, [
    "Bearer stale-access",
    "Bearer renewed-access",
    "Bearer renewed-access",
  ]);

  // 2. 401 刷新时返回 invalid_grant -> kind: "auth"。
  await assert.rejects(
    usage.readQuotaDirect({
      version: "1.5.20",
      deadline: Date.now() + 10_000,
      stored: async () => baseToken,
      fetch: async (url) => {
        if (String(url).includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        }
        return new Response("unauthorized", { status: 401 });
      },
    }),
    (error) => error?.kind === "auth",
  );

  // 3. 403 账号停用与验证要求 -> kind: "account" 精确投影。
  await assert.rejects(
    usage.readQuotaDirect({
      version: "1.5.20",
      deadline: Date.now() + 10_000,
      stored: async () => baseToken,
      fetch: async () =>
        new Response(
          JSON.stringify({
            error: {
              status: "PERMISSION_DENIED",
              message:
                "This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.",
            },
          }),
          { status: 403 },
        ),
    }),
    (error) => error?.kind === "account" && error?.message === "agy_account_disabled",
  );

  await assert.rejects(
    usage.readQuotaDirect({
      version: "1.5.20",
      deadline: Date.now() + 10_000,
      stored: async () => baseToken,
      fetch: async () =>
        new Response(
          JSON.stringify({
            error: { status: "PERMISSION_DENIED", details: [{ reason: "VALIDATION_REQUIRED" }] },
          }),
          { status: 403 },
        ),
    }),
    (error) => error?.kind === "account" && error?.message === "agy_verification_required",
  );
});

test("fetchUsage widens default and max timeout headroom to 20s / 25s inside Host 30s budget", async (t) => {
  const { mkdtemp, writeFile, chmod, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fetchUsage } = await loadPatchedVendor("agy-cli/usage.mjs");
  const root = await mkdtemp(join(tmpdir(), "lcode-agy-timeout-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, process.platform === "win32" ? "agy.cmd" : "agy");
  await writeFile(
    bin,
    process.platform === "win32" ? "@echo off\r\necho 1.5.20\r\n" : "#!/bin/sh\necho 1.5.20\n",
  );
  await chmod(bin, 0o700);
  const quotaPayload = {
    groups: [
      {
        displayName: "Gemini",
        buckets: [{ bucketId: "5h", displayName: "5 hours", remainingFraction: 0.5 }],
      },
    ],
  };

  let defaultRemaining = 0;
  const beforeDefault = Date.now();
  await fetchUsage(bin, {
    direct: true,
    tempRoot: root,
    quota: async ({ deadline }) => {
      defaultRemaining = deadline - beforeDefault;
      return quotaPayload;
    },
  });
  assert.ok(defaultRemaining >= 19_000 && defaultRemaining <= 21_500, `got ${defaultRemaining}`);

  let maxRemaining = 0;
  const beforeMax = Date.now();
  await fetchUsage(bin, {
    direct: true,
    timeoutMs: 60_000,
    tempRoot: root,
    quota: async ({ deadline }) => {
      maxRemaining = deadline - beforeMax;
      return quotaPayload;
    },
  });
  assert.ok(maxRemaining >= 24_000 && maxRemaining <= 26_500, `got ${maxRemaining}`);
});
