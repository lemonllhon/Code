import assert from "node:assert/strict";
import test from "node:test";
import { PNG } from "pngjs";
import { NodeKiroImage } from "./kiro-image.mjs";
import { loadPatchedVendor } from "./vendor-test-support.js";
import { account, fixture } from "./backport-test-support.js";

const channelRefusal = "Illegal API invocation from an unapproved channel";
for (const [channel, origin, path] of [
  ["workbuddy", "https://copilot.tencent.com", "/v2/chat/completions"],
  ["workbuddy-ai", "https://www.workbuddy.ai", "/v2/chat/completions"],
  ["workbuddy", "https://copilot.tencent.com", "/v1/messages"],
]) {
  test(`${channel} ${path} preserves channel and request-format rejection without a second dispatch`, async (t) => {
    const cases = [
      {
        status: 400,
        body: { code: 11128, msg: channelRefusal, requestId: "request-one" },
        expected: {
          type: "permission_error",
          code: "workbuddy_channel_rejected",
          upstream_code: 11128,
          request_id: "request-one",
        },
      },
      {
        status: 403,
        body: {
          error: {
            code: "400001",
            internal_code: "11004",
            message: channelRefusal,
            request_id: "request-two",
          },
        },
        expected: {
          type: "permission_error",
          code: "workbuddy_channel_rejected",
          upstream_code: 11004,
          request_id: "request-two",
        },
      },
      {
        status: 400,
        body: { code: "11128", msg: "first message is not system prompt" },
        expected: {
          type: "invalid_request_error",
          code: "workbuddy_system_prompt_required",
          upstream_code: 11128,
        },
      },
      { status: 400, body: { code: 11128, msg: "Illegal API invocation", debug: channelRefusal } },
      {
        status: 403,
        body: { code: 11140, msg: "Account has been restricted due to unusual activity" },
        expected: { type: "permission_error", code: 11140 },
      },
      {
        status: 400,
        body: { code: 14018, msg: "Credits exhausted" },
        expected: { type: "insufficient_quota", code: 14018 },
      },
    ];
    let active;
    const route = /\/(?:chat\/completions|messages)$/u;
    const f = await fixture(t, channel, ({ path }) =>
      route.test(path)
        ? {
            status: active.status,
            json: active.body,
            headers: { "x-lcode-workbuddy-request-rejection": "true" },
          }
        : { json: {} },
    );
    const a = account({
      type: "oauth",
      access: "fixture-access",
      refresh: "fixture-refresh",
      uid: "fixture-user",
      expires: Date.now() + 3600_000,
    });
    for (const item of cases) {
      active = item;
      const before = f.calls.filter((call) => route.test(call.path)).length;
      const response = await f.driver.fetch(
        new Request(origin + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "fixture-model",
            max_tokens: 16,
            reasoning_effort: "low",
            messages: [
              { role: "system", content: "Fixture instructions" },
              { role: "user", content: "Fixture request" },
            ],
          }),
        }),
        a.context,
      );
      assert.equal(response.status, item.status);
      const requestRejection =
        item.expected?.code === "workbuddy_channel_rejected" ||
        item.expected?.code === "workbuddy_system_prompt_required";
      assert.equal(
        response.headers.get("x-lcode-workbuddy-request-rejection"),
        requestRejection ? "true" : null,
      );
      const body = await response.json();
      if (item.expected) {
        for (const [key, value] of Object.entries(item.expected))
          assert.equal(body.error[key], value);
        if (item.expected.code === "workbuddy_channel_rejected") {
          assert.match(body.error.message, /supported client/i);
          assert.doesNotMatch(body.error.message, /REFUSED\.md/);
        }
      } else {
        assert.deepEqual(body, item.body, "debug text cannot establish channel denial");
      }
      const inference = f.calls.filter((call) => route.test(call.path));
      assert.equal(inference.length, before + 1);
      assert.ok(inference.at(-1).path.endsWith(path));
      assert.deepEqual(a.writes, []);
    }
  });
}

test("Qoder retains reasoning alongside tool repair and only aggregates same-unit pools", async () => {
  const { _internal: m } = await loadPatchedVendor("qoder/index.mjs");
  const rows = m.qoderMessages([
    {
      role: "assistant",
      content: "working",
      reasoning_content: "retained",
      tool_calls: [{ id: "c", type: "function", function: { name: "run", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "c", content: "done" },
    { role: "assistant", content: "finished", reasoning_content: "retained-again" },
  ]);
  assert.equal(rows[0].reasoning_content, "retained");
  assert.equal(rows.at(-1).reasoning_content, "retained-again");
  const quota = (unit) =>
    m.parseUsage({
      displayMode: "qoder",
      qoderUsage: {
        userQuota: { total: 100, used: 100 },
        addOnQuota: { total: 100, used: 0, unit },
      },
    });
  assert.equal(quota("credits").windows[0].used, 50);
  assert.equal(
    quota("tokens").windows.some((w) => w.name === "Total credits"),
    false,
  );
});
test("WorkBuddy wallet-only packages retain explicit zero and reasoning uses the native field", async () => {
  const { _internal: m } = await loadPatchedVendor("workbuddy/index.mjs");
  for (const balance of [0, 42]) {
    const value = m.usageOf({ Packages: [{ CycleRemainCapacity: balance }] }, "Fixture");
    assert.equal(value.windows[0].balance, balance);
    assert.equal(value.windows[0].limit, undefined);
  }
  const rows = [{ role: "assistant", content: "hello", reasoning_content: "thinking" }];
  const projected = structuredClone(rows);
  m.asReasoning(projected);
  assert.equal(projected[0].reasoning, "thinking");
  assert.equal(rows[0].reasoning_content, "thinking");
});
test("Kiro fits an oversized history image in Node without mutating caller history", async () => {
  const { _internal: m } = await loadPatchedVendor("kiro/index.mjs");
  const small = PNG.sync.write({ width: 2, height: 2, data: Buffer.alloc(16, 200) });
  const b64 = Buffer.concat([small, Buffer.alloc(4 * 1024 * 1024)]).toString("base64");
  const input = {
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: b64 } },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "seen" }] },
      { role: "user", content: "next" },
    ],
  };
  const previous = globalThis.__lcodeKiroImage;
  globalThis.__lcodeKiroImage = NodeKiroImage;
  try {
    const output = JSON.parse(await m.kiroBody(input, "claude-sonnet-4", "", 0));
    const image = output.conversationState.history[0].userInputMessage.images[0];
    assert.ok(image.source.bytes.length < m.IMAGE_LIMIT);
    assert.equal(input.messages[0].content[0].source.data, b64);
  } finally {
    globalThis.__lcodeKiroImage = previous;
  }
});
for (const channel of ["zai", "bigmodel"])
  test(`${channel} structured concurrency refusal sends only one model POST`, async (t) => {
    const f = await fixture(t, channel, ({ path }) =>
      path.includes("/v1/messages")
        ? { status: 429, json: { error: { code: "3008", message: "concurrency limit exceeded" } } }
        : { json: {} },
    );
    const a = account({
      type: "oauth",
      access: "fixture.key",
      refresh: JSON.stringify({
        site: channel,
        key: "fixture.key",
        jwt: "",
        device: "fixture-device",
      }),
      expires: 0,
    });
    const response = await f.driver.fetch(
      new Request(
        (channel === "zai" ? "https://api.z.ai" : "https://open.bigmodel.cn") +
          "/api/anthropic/v1/messages",
        {
          method: "POST",
          body: JSON.stringify({
            model: "GLM-5.3-Flash",
            max_tokens: 16,
            messages: [{ role: "user", content: "OK" }],
          }),
        },
      ),
      a.context,
    );
    assert.equal(response.status, 429);
    await response.text();
    assert.equal(f.calls.filter((c) => c.path.includes("/v1/messages")).length, 1);
  });
test("MiniMax temporary device poll failure retries the same PKCE authorization", async (t) => {
  const { _internal: m } = await loadPatchedVendor("minimax/index.mjs");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(String(init.body));
    if (calls.length === 1) throw Object.assign(new Error("fixture reset"), { code: "ECONNRESET" });
    return Response.json({
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      expires_in: 3600,
    });
  });
  const pending = m.pollDevice(
    { account: "https://fixture.invalid" },
    {
      intervalMs: 10,
      deadline: Date.now() + 60_000,
      poll: { device_code: "fixture-device" },
      verifier: "fixture-verifier",
    },
  );
  t.mock.timers.tick(10);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(3000);
  const value = await pending;
  assert.equal(value.access, "fixture-access");
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
});

for (const channel of ["qoder", "qoder-cn"])
  test(`${channel} actual native check-in preserves its runtime prerequisite or campaign deadline`, async (t) => {
    const end = Date.now() + 23 * 3600_000;
    const f = await fixture(t, channel, () => ({
      json: {
        campaigns: [
          {
            campaignId: "fixture",
            actionType: "CLAIM_BENEFIT",
            claimStatus: "CLAIMED",
            startAt: Date.now() - 3600_000,
            endAt: end,
            benefit: { amount: 12 },
          },
        ],
      },
    }));
    const a = account({
      type: "oauth",
      access: "fixture-access",
      refresh: "fixture-refresh",
      expires: Date.now() + 3600_000,
      uid: "fixture-user",
      machineId: "fixture-machine",
    });
    const value = await f.driver.checkin(a.context);
    if (
      channel === "qoder" &&
      value.outcome === "failed" &&
      value.error === "dependency_required"
    ) {
      // 国际版先读取原生设备身份；测试环境没有安装时必须明确依赖且不发活动请求。
      assert.equal(f.calls.length, 0);
      return;
    }
    assert.equal(value.outcome, "done");
    assert.ok(Date.parse(value.validUntil) >= end);
    assert.equal(value.until, undefined);
  });

test("Cursor picker aliases resolve to IDs the account can actually run", async () => {
  const { _internal: m } = await loadPatchedVendor("cursor/index.mjs");
  const listed = [{ modelId: "claude-haiku-5-5" }, { modelId: "claude-opus-5-5-high" }];
  const ids = new Set(listed.map((v) => v.modelId));
  const models = m.modelsOf(
    [{ name: "claude-haiku-5-5-thinking", supportsAgent: true }],
    ids,
    listed,
  );
  assert.ok(models.some((v) => v.fam.length));
  const value = m.request(models, models[0].id, "high", false);
  assert.ok(ids.has(value.id), value.id);
});
test("Cursor waiting on tool results pauses its idle clock; a stalled upstream returns 502", async (t) => {
  const { Quiet } = await loadPatchedVendor("cursor/native-session.mjs");
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const errors = [];
  const quiet = new Quiet({ idle: 100, quiet: 400 }, (error) => errors.push(error));
  quiet.waiting = true;
  quiet.arm();
  t.mock.timers.tick(99);
  assert.equal(errors.length, 0);
  quiet.pause();
  t.mock.timers.tick(500);
  assert.equal(errors.length, 0);
  quiet.resume();
  t.mock.timers.tick(100);
  assert.equal(errors[0].status, 502);
});
for (const channel of ["workbuddy", "workbuddy-ai"])
  test(`${channel} Claude protocol follows its region and preserves native Messages history without hidden retries`, async (t) => {
    const f = await fixture(t, channel, ({ path }) =>
      path === "/v3/config"
        ? {
            json: {
              code: 0,
              data: {
                agents: [{ name: "cli", models: ["claude-opus-5.5"] }],
                models: [{ id: "claude-opus-5.5", name: "Claude", credits: "1.00" }],
              },
            },
          }
        : { status: 400, json: { error: "fixture refusal" } },
    );
    const a = account({
      type: "oauth",
      access: "fixture-access",
      refresh: "fixture-refresh",
      expires: Date.now() + 3600_000,
    });
    const model = (await f.driver.models(a.context)).find((v) => v.id === "claude-opus-5.5");
    assert.ok(model);
    const native = channel === "workbuddy";
    assert.equal(model.protocol, native ? "anthropic-messages" : "openai-chat-completions");
    const body = {
      model: model.id,
      max_tokens: 16,
      system: "Keep instructions",
      output_config: { effort: "max" },
      messages: [{ role: "user", content: "OK" }],
    };
    const response = await f.driver.fetch(
      new Request(model.baseURL + (native ? "/messages" : "/chat/completions"), {
        method: "POST",
        body: JSON.stringify(body),
      }),
      a.context,
    );
    assert.equal(response.status, 400);
    await response.text();
    const sent = f.calls.filter((c) => /\/(?:messages|chat\/completions)$/.test(c.path));
    assert.equal(sent.length, 1);
    assert.match(sent[0].headers["user-agent"], /WorkBuddy\/(?:5\.9\.3|5\.8\.4)/);
    if (native) {
      const value = JSON.parse(sent[0].body);
      assert.equal(value.system, body.system);
      assert.equal(value.output_config.effort, "max");
    }
  });
