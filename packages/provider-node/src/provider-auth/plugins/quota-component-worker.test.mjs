import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Worker } from "node:worker_threads";
import test from "node:test";
import { transform } from "esbuild";
import { generateAuthPluginWorkerSource } from "../../../../../scripts/build-auth-plugin-worker.mjs";
import { PluginWorkerTransport } from "./transport.ts";

// 在内存中构建真正的固定 Worker，生成文件由主代理统一更新。
const { source } = await generateAuthPluginWorkerSource();
const { code } = await transform(source, { loader: "ts", format: "esm" });
const { PLUGIN_WORKER_SOURCE } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const oauth = {
  type: "oauth",
  access: "fixture-access",
  refresh: "fixture-refresh",
  expires: Date.now() + 3600000,
};
const grants = {
  cline: { type: "api", key: "fixture-key" },
  cursor: {
    ...oauth,
    access:
      "e30." +
      Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
        "base64url",
      ) +
      ".fixture",
  },
  "minimax-code": { ...oauth, realUserID: "fixture-user" },
  "minimax-code-global": { ...oauth, realUserID: "fixture-user" },
  "mimo-app": {
    ...oauth,
    access: JSON.stringify({ serviceToken: "fixture-session" }),
    refresh: JSON.stringify({
      userId: "fixture-user",
      passToken: "fixture-pass",
      region: "SGP",
    }),
  },
};
const ok = (body) => ({ body });
const failed = (status = 503) => ({ status, body: { privateError: "never-projected" } });
const limits = ok({
  success: true,
  data: { limits: [{ type: "weekly", percentUsed: 100 }] },
});
const identity = ok({
  success: true,
  data: { clineUserId: "candidate-a", subject: "candidate-b", id: "candidate-c" },
});

async function fixture(t, channel, route) {
  const calls = [];
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
      /* Consume synthetic request. */
    }
    calls.push(req.url);
    const reply = await route(req.url, req.headers);
    if (reply?.disconnect) return req.socket.destroy();
    res.writeHead(reply?.status ?? 200, {
      "content-type": "application/json",
      ...reply?.headers,
    });
    res.end(reply?.text ?? JSON.stringify(reply?.body ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const worker = new Worker(PLUGIN_WORKER_SOURCE, {
    eval: true,
    workerData: { channel, fixtureOrigin: `http://127.0.0.1:${server.address().port}` },
    stdout: true,
    stderr: true,
  });
  const transport = new PluginWorkerTransport(channel, undefined, undefined, undefined, undefined, {
    worker,
  });
  t.after(async () => {
    await transport.dispose();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    calls,
    quota: () =>
      transport.call("quota", {}, { read: async () => grants[channel], write: async () => {} }),
  };
}

for (const mode of ["http", "network", "business", "parse"]) {
  test(`Cline all balance candidates ${mode} failure retains exhausted Pass and recovery signal`, async (t) => {
    const f = await fixture(t, "cline", (path) => {
      if (path.endsWith("/usage-limits")) return limits;
      if (path.endsWith("/users/me")) return identity;
      if (path.endsWith("/balance")) {
        if (mode === "network") return { disconnect: true };
        if (mode === "business") return ok({ success: false, error: "never-projected" });
        if (mode === "parse") return { text: "not-json" };
        return failed();
      }
      return failed(404);
    });
    const out = await f.quota();
    assert.equal(out.windows[0].used, 100);
    assert.equal(out.partial, true);
    assert.equal(
      f.calls.filter((path) => path.endsWith("/balance")).length,
      mode === "parse" ? 1 : 3,
    );
    assert.equal(JSON.stringify(out).includes("never-projected"), false);
  });
}

test("Cline candidate fallback restores balance only and keeps failed limits partial", async (t) => {
  let limitsStatus = 503;
  const f = await fixture(t, "cline", (path) => {
    if (path.endsWith("/usage-limits")) return limitsStatus === 200 ? limits : failed(limitsStatus);
    if (path.endsWith("/users/me")) return identity;
    if (path.endsWith("/candidate-b/balance"))
      return ok({ success: true, data: { balance: 2000000 } });
    if (path.endsWith("/balance")) return failed();
    return failed(404);
  });
  const partial = await f.quota();
  assert.equal(partial.balance, "$2.00");
  assert.equal(partial.partial, true);
  assert.ok(partial.error);
  limitsStatus = 404;
  const absent = await f.quota();
  assert.equal(absent.balance, "$2.00");
  assert.equal(absent.partial, undefined);
  assert.equal(absent.error, undefined);
  limitsStatus = 200;
  const complete = await f.quota();
  assert.equal(complete.windows[0].used, 100);
  assert.equal(complete.partial, undefined);
  assert.equal(complete.error, undefined);
});

for (const mode of ["http", "network", "parse"]) {
  test(`Cursor auxiliary hardLimit ${mode} failure preserves successful pool readings`, async (t) => {
    const f = await fixture(t, "cursor", (path) => {
      if (path.endsWith("/GetCurrentPeriodUsage"))
        return ok({ planUsage: { autoPercentUsed: 100, apiPercentUsed: 25 } });
      if (path.endsWith("/GetHardLimit")) {
        if (mode === "network") return { disconnect: true };
        if (mode === "parse") return { text: "not-json" };
        return failed();
      }
      return failed(404);
    });
    const out = await f.quota();
    assert.equal(out.windows[0].used, 100);
    assert.equal(out.windows[1].used, 25);
    assert.equal(out.partial, true);
  });
}

test("MiMo swallowed app usage failure produces safe error without a numeric success", async (t) => {
  let broken = true;
  const f = await fixture(t, "mimo-app", (path) => {
    if (path === "/api/user/xiaomi/subscription/self")
      return ok({ code: 0, data: { current: { title: "MiMo Pro" } } });
    if (path === "/api/user/usage")
      return broken
        ? failed()
        : ok({ code: 0, data: { percent: 0, resetDate: "2027-01-01T00:00:00Z" } });
    return failed(401); // The independent Token Plan is optional on the App path.
  });
  const out = await f.quota();
  assert.equal(out.plan, "MiMo Pro");
  assert.equal(out.error, "Quota component request failed");
  broken = false;
  const complete = await f.quota();
  assert.equal(complete.windows[0].used, 100);
  assert.equal(complete.partial, undefined);
  assert.equal(complete.error, undefined);
});

for (const channel of ["minimax-code", "minimax-code-global"]) {
  test(`${channel} existing failed planQuota error remains recoverable`, async (t) => {
    const f = await fixture(t, channel, (path) => {
      if (path.startsWith("/matrix/api/v1/user/get_user_extra_info"))
        return ok({
          workspaces: [
            {
              workspace_type: 0,
              workspace_id: 7,
              has_token_plan: true,
              op_group_id: "fixture-group",
            },
          ],
        });
      if (path.startsWith("/matrix/api/v1/commerce/get_membership_info"))
        return ok({ has_token_plan: true, op_group_id: "fixture-group", token_plan_tier: "Pro" });
      if (path === "/v1/api/openplatform/coding_plan/remains") return failed();
      return failed(404);
    });
    const out = await f.quota();
    assert.match(out.error, /HTTP 503/);
    assert.deepEqual(out.windows, []);
    assert.equal(
      f.calls.filter((path) => path === "/v1/api/openplatform/coding_plan/remains").length,
      1,
    );
  });
}

test("MiniMax CN Worker fallback clears only the recovered membership component", async (t) => {
  let membershipCalls = 0;
  const f = await fixture(t, "minimax-code", (path) => {
    if (path.startsWith("/matrix/api/v1/user/get_user_extra_info"))
      return ok({ workspaces: [{ workspace_type: 0, workspace_id: 7 }] });
    if (path.startsWith("/matrix/api/v1/commerce/get_membership_info")) {
      membershipCalls++;
      return membershipCalls === 1
        ? { disconnect: true }
        : ok({ has_token_plan: false, opcredit_balance: "10" });
    }
    return failed(404);
  });
  const result = await f.quota();
  assert.equal(membershipCalls, 2);
  assert.equal(result.error, undefined);
  assert.equal(result.partial, undefined);
  assert.equal(result.balance, "10 credits");
});

test("MiMo independent Token Plan detail failure is optional on a healthy App path", async (t) => {
  const f = await fixture(t, "mimo-app", (path) => {
    if (path === "/api/user/xiaomi/subscription/self")
      return ok({ code: 0, data: { current: { title: "MiMo Pro" } } });
    if (path === "/api/user/usage")
      return ok({ code: 0, data: { percent: 25, resetDate: "2027-01-01T00:00:00Z" } });
    return failed();
  });
  const out = await f.quota();
  assert.equal(out.windows[0].used, 75);
  assert.equal(out.partial, undefined);
  assert.equal(out.error, undefined);
});

test("MiMo legitimate no-window free usage stays unchanged", async (t) => {
  const f = await fixture(t, "mimo-app", (path) => {
    if (path === "/api/user/xiaomi/subscription/self") return ok({ code: 0, data: {} });
    if (path === "/api/user/usage") return ok({ code: 0, data: {} });
    return failed(401);
  });
  const out = await f.quota();
  assert.equal(out.plan, "Free");
  assert.equal(out.partial, undefined);
  assert.equal(out.error, undefined);
});
