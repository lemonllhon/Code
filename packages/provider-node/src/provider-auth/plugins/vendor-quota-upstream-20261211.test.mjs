import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.js";

for (const channel of ["qoder", "qoder-cn", "qoder-team"]) {
  test(`${channel} keeps its sign-in when the vendor declines a daily allowance`, async () => {
    const {
      _internal: { failure, SITES },
    } = await loadPatchedVendor("qoder/index.mjs");
    assert.ok(SITES[channel]);
    const result = failure(
      403,
      JSON.stringify({ code: 145, message: "Daily allowance exhausted" }),
    );
    assert.equal(result.status, 429);
    assert.ok(!result.lapsed);
    assert.equal(failure(403, "invalid token").lapsed, true);
  });
}

test("MiniMax distinguishes unexpired check-in credits and counts only usable reset cards", async () => {
  const {
    _internal: { creditsWindow, resetsOf },
  } = await loadPatchedVendor("minimax/index.mjs");
  const grant = { credit_type: 2, granted_amount: 6, remaining_amount: 4, expire_at_ms: 2000 };
  assert.equal(creditsWindow([grant], 1000).free, true);
  assert.equal(creditsWindow([{ ...grant, credit_type: 1 }], 1000).free, undefined);
  assert.equal(creditsWindow([grant], 3000), undefined);
  assert.deepEqual(resetsOf([{ expire_time: 2000 }]), {
    count: 1,
    until: new Date(2000).toISOString(),
    each: [{ until: new Date(2000).toISOString() }],
  });
});

test("Kiro reports the only enabled region's balance once and an unread region without a number", async () => {
  const { regionsUsage } = await loadPatchedVendor("kiro/index.mjs", ["regionsUsage"]);
  const limits = {
    subscriptionInfo: { subscriptionTitle: "Kiro" },
    usageBreakdownList: [
      { displayNamePlural: "Credits", currentUsageWithPrecision: 30, usageLimitWithPrecision: 100 },
    ],
  };
  const result = regionsUsage([
    { region: "us-east-1", l: limits },
    { region: "eu-central-1", error: new Error("unavailable") },
  ]);
  assert.equal(result.usage.windows.filter((w) => w.limit === 100).length, 1);
  const missing = result.usage.windows.find((w) => w.name.includes("eu-central-1"));
  assert.equal(missing.limit, undefined);
  assert.equal(missing.amount, undefined);
});

test("Qoder structured output becomes JSON text in streamed and collected replies; explicit tools remain intact", async () => {
  const { prepareOutput, answer } = await loadPatchedVendor("qoder/index.mjs", [
    "prepareOutput",
    "answer",
  ]);
  const format = {
    type: "json_schema",
    json_schema: {
      schema: { type: "object", properties: { n: { type: "number" } }, required: ["n"] },
    },
  };
  for (const stream of [false, true]) {
    const chat = prepareOutput({ model: "fixture", messages: [], stream, response_format: format });
    assert.deepEqual(chat.tools[0].function.parameters, format.json_schema.schema);
    async function* rows() {
      yield { text: "model preamble" };
      yield { tool: { name: chat.tools[0].function.name, index: 0, args: '{"n":' } };
      yield { args: { index: 0, text: "7}" } };
      yield { stop: "tool_calls", usage: { credit: 0.3 } };
    }
    const it = rows();
    const res = await answer({ it, first: await it.next() }, chat);
    if (stream) {
      const chunks = (await res.text())
        .split("\n")
        .filter((l) => l.startsWith("data: {"))
        .map((l) => JSON.parse(l.slice(6)));
      assert.deepEqual(JSON.parse(chunks.map((c) => c.choices[0].delta.content ?? "").join("")), {
        n: 7,
      });
      assert.equal(chunks.at(-1).usage.credit, 0.3);
    } else {
      const value = await res.json();
      assert.deepEqual(JSON.parse(value.choices[0].message.content), { n: 7 });
      assert.equal(value.choices[0].finish_reason, "stop");
    }
  }
  const tools = [{ type: "function", function: { name: "other" } }];
  assert.deepEqual(prepareOutput({ messages: [], tools, response_format: format }).tools, tools);
});

test("Qoder uses the vendor's last explicit net charge and never the pre-discount charge", async () => {
  const {
    _internal: { events },
  } = await loadPatchedVendor("qoder/index.mjs");
  const frame = (body) =>
    `data:${JSON.stringify({ headers: {}, body: typeof body === "string" ? body : JSON.stringify(body), statusCodeValue: 200, statusCode: "OK" })}\n\n`;
  for (const charge of [0.25, 0, undefined, -1]) {
    const frames =
      frame({ choices: [{ delta: { content: "ok" } }] }) +
      frame({ choices: [], usage: { credits: charge, original_credits: 9 } }) +
      frame({ choices: [], usage: { prompt_tokens: 3 } }) +
      frame("[DONE]");
    let end;
    for await (const e of events(new Response(frames).body)) end = e;
    assert.equal(end.usage.credit, charge >= 0 ? charge : undefined);
  }
});

test("account authorization stores the explicit credit choice on this grant alone", async () => {
  const { authorize, methodsFor } = await import("./compatibility.mjs");
  const hooks = {
    auth: {
      methods: [
        {
          type: "oauth",
          label: "Fixture",
          authorize: async () => ({ type: "success", access: "fixture" }),
        },
      ],
    },
  };
  for (const channel of ["qoder", "qoder-cn", "qoder-team"]) {
    const [method] = methodsFor(hooks, channel);
    if (channel === "qoder-team") {
      assert.ok(!method.fields?.some((f) => f.key === "qoderPaidCredits"));
      const grant = await (
        await authorize(hooks, channel, method.id, { qoderPaidCredits: "on" })
      ).callback();
      assert.equal(grant.qoderPaidCredits, undefined);
      continue;
    }
    assert.equal(method.fields.find((f) => f.key === "qoderPaidCredits").defaultValue, "off");
    for (const [supplied, expected] of [
      [{}, false],
      [{ qoderPaidCredits: "on" }, true],
      [{ qoderPaidCredits: "off" }, false],
    ]) {
      const grant = await (await authorize(hooks, channel, method.id, supplied)).callback();
      assert.equal(grant.qoderPaidCredits, expected);
    }
    await assert.rejects(
      authorize(hooks, channel, method.id, { qoderPaidCredits: "true" }),
      /Invalid/,
    );
  }
});

test("Kiro mixed overage keeps one account cap and the regional order facts", async () => {
  const { regionsUsage } = await loadPatchedVendor("kiro/index.mjs", ["regionsUsage"]);
  const region = (region, used, plan, cap) => ({
    region,
    l: {
      overageConfiguration: { overageStatus: cap ? "ENABLED" : "DISABLED" },
      usageBreakdownList: [
        {
          displayName: "Credit",
          displayNamePlural: "Credits",
          currentUsageWithPrecision: used,
          usageLimitWithPrecision: plan,
          usageLimit: plan,
          overageCap: cap,
          overageCapWithPrecision: cap,
          currentOverages: Math.max(0, used - plan),
        },
      ],
    },
  });
  const { usage, regions } = regionsUsage([
    region("us-east-1", 1300, 1000, 10000),
    region("eu-central-1", 500, 10000, 0),
  ]);
  const caps = usage.windows.filter((w) => w.kind !== "informational");
  assert.deepEqual(
    caps.map((w) => [w.name, w.amount, w.limit]),
    [["Credits + overage", 1800, 21000]],
  );
  assert.deepEqual(
    regions.map((r) => [r.region, r.overage, r.full]),
    [
      ["us-east-1", true, false],
      ["eu-central-1", false, false],
    ],
  );
  const unavailable = regionsUsage(
    [{ region: "us-east-1", error: Error("offline") }],
    Date.now(),
    "us-east-1",
  );
  assert.ok(unavailable.usage.windows.every((w) => w.used === undefined && w.limit === undefined));
});

test("Kiro carries an image-only tool reply and its explanatory text", async () => {
  const {
    _internal: { buildKiro },
  } = await loadPatchedVendor("kiro/index.mjs");
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const r = {
    messages: [
      { role: "user", content: "read" },
      {
        role: "assistant",
        content: [{ type: "tool_use", name: "view_image", id: "a", input: {} }],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "a",
            content: [
              { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
            ],
          },
        ],
      },
    ],
  };
  const msg = JSON.parse(buildKiro(r, "fixture", "", 0)).conversationState.currentMessage
    .userInputMessage;
  assert.equal(msg.images[0].source.bytes, png);
  assert.match(
    msg.userInputMessageContext.toolResults[0].content[0].text,
    /attached to this message/,
  );
});

test("MiniMax check-in keeps an actionable stage and code even if the vendor also sent a private diagnostic", async () => {
  const { checked } = await loadPatchedVendor("minimax/index.mjs", ["checked"]);
  const { normalizePluginCheckinReply } = await import("./checkin-reply.mjs");
  for (const [env, stage] of [
    [{ base_resp: { status_code: 610, status_msg: "fixture private" } }, "claim"],
    [{ statusInfo: { code: 610, message: "fixture private" } }, "status"],
  ]) {
    assert.throws(
      () => checked(env, `check-in ${stage}`),
      (e) => {
        const reply = normalizePluginCheckinReply(
          { outcome: "failed", message: e.message },
          "minimax-code",
        );
        assert.deepEqual(reply.vendorFailure, { stage, source: "vendor", code: "610" });
        assert.doesNotMatch(JSON.stringify(reply), /private/);
        return true;
      },
    );
  }
});

test("Kiro dispatches once to the region with included plan credits before using a region's overage", async (t) => {
  const { KiroAuthPlugin } = await loadPatchedVendor("kiro/index.mjs");
  const requests = [];
  let europeSpent = false;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(String(input));
    const region = url.hostname.split(".")[1];
    if (url.pathname === "/List-Available-Profiles")
      return Response.json({
        profiles: [{ arn: `arn:aws:codewhisperer:${region}:123456789012:profile/fixture` }],
      });
    if (url.pathname === "/Get-Usage-Limits") {
      const us = region === "us-east-1",
        used = us ? 1300 : europeSpent ? 1000 : 100;
      return Response.json({
        overageConfiguration: { overageStatus: us ? "ENABLED" : "DISABLED" },
        usageBreakdownList: [
          {
            displayNamePlural: "Credits",
            usageLimitWithPrecision: 1000,
            currentUsageWithPrecision: used,
            overageCapWithPrecision: us ? 10000 : 0,
            currentOverages: Math.max(0, used - 1000),
          },
        ],
      });
    }
    if (url.pathname === "/featureConfiguration") return Response.json({ configuration: {} });
    assert.equal(url.pathname, "/generateAssistantResponse");
    requests.push([region, JSON.parse(init.body).profileArn]);
    return Response.json({ message: "fixture end" }, { status: 400 });
  });
  let grant = {
    type: "oauth",
    access: "fixture",
    refresh: "fixture-r",
    expires: Date.now() + 3600000,
    method: "idc",
    loginProvider: "Enterprise",
    region: "us-east-1",
    clientId: "fixture-id",
    clientSecret: "fixture-secret",
    accountId: "fixture-only",
  };
  const hooks = await KiroAuthPlugin({
    client: {
      auth: {
        set: async ({ body }) => {
          grant = body;
        },
      },
    },
  });
  for (const expected of ["eu-central-1", "us-east-1"]) {
    await hooks.auth.usage(async () => grant);
    const loader = await hooks.auth.loader(async () => grant);
    const res = await loader.fetch("https://fixture.invalid/v1/messages", {
      method: "POST",
      routingSingleAttempt: true,
      body: JSON.stringify({ model: "fixture", messages: [{ role: "user", content: "fixture" }] }),
    });
    await res.text();
    assert.deepEqual(requests.splice(0), [
      [expected, `arn:aws:codewhisperer:${expected}:123456789012:profile/fixture`],
    ]);
    europeSpent = true;
  }
});
