import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor as load, sseData } from "./vendor-test-support.ts";

test("Quick Windows Credential Manager supports PowerShell 5.1 multi-account output", async () => {
  const { parseCredentialsOutput } = await load("aws-quick/lib/wincred.mjs");
  const good = [1, 2].map((n) => ({
    target: `quickwork-fixture-${n}`,
    data: { refresh_token: `fake-${n}` },
  }));
  assert.deepEqual(
    parseCredentialsOutput(JSON.stringify({ value: [...good, { target: "discard" }], Count: 3 })),
    good,
  );
  assert.deepEqual(parseCredentialsOutput(JSON.stringify(good[0])), [good[0]]);
  assert.deepEqual(parseCredentialsOutput(JSON.stringify(good)), good);
  assert.deepEqual(parseCredentialsOutput("invalid"), []);
});

test("Command Code omits a rejected surrogate keyword from the outbound schema only", async () => {
  const { generateBody } = await load("commandcode/index.mjs", ["generateBody"]);
  const parameters = {
    type: "object",
    properties: {
      path: { type: "string", pattern: "^[^\\uD800-\\uDFFF]*$", minLength: 1 },
      pattern: { type: "string", pattern: "^[a-z]+$" },
    },
  };
  const before = structuredClone(parameters);
  const sent = generateBody({
    model: "fixture",
    messages: [{ role: "user", content: "test" }],
    tools: [{ type: "function", function: { name: "read_fixture", parameters } }],
  });
  assert.deepEqual(sent.params.tools[0].input_schema.properties.path, {
    type: "string",
    minLength: 1,
  });
  assert.equal(sent.params.tools[0].input_schema.properties.pattern.pattern, "^[a-z]+$");
  assert.deepEqual(parameters, before);
});

test("ZCode ready poll without access token diagnoses sign-in and skips exchange", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    if (path.endsWith("/init"))
      return Response.json({
        code: 0,
        data: {
          flow_id: "fixture",
          authorize_url: "https://chat.z.ai/login",
          poll_interval_sec: 0,
        },
      });
    if (path.endsWith("/poll/fixture"))
      return Response.json({ code: 0, data: { status: "ready", token: "fake-jwt" } });
    throw new Error("unexpected fixture endpoint");
  });
  const { ZCodeAuthPlugin } = await load("zcode/index.mjs");
  const hooks = await ZCodeAuthPlugin();
  const method = hooks.auth.methods.find((x) => x.label === "ZCode: Z.ai GLM Coding Plan");
  const result = await (await method.authorize()).callback();
  assert.equal(result.type, "failed");
  assert.match(result.error, /ready without an OAuth access token/);
  assert.equal(
    calls.some((path) => path.endsWith("/auth/z/login")),
    false,
  );
});

test("WorkBuddy keeps reasoning deltas contiguous and forwards real tool calls", async (t) => {
  const call = {
    index: 0,
    id: "call_fixture",
    type: "function",
    function: { name: "fixture", arguments: "{}" },
  };
  const deltas = [
    { reasoning_content: "some ", tool_calls: [] },
    { reasoning_content: "thoughts", tool_calls: [] },
    { tool_calls: [call] },
  ];
  const wire =
    deltas
      .map((delta) => `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`)
      .join("") + "data: [DONE]\n\n";
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/chat/completions"))
      return new Response(wire, { headers: { "content-type": "text/event-stream" } });
    return Response.json({});
  });
  const { WorkBuddyAuthPlugin } = await load("workbuddy/index.mjs");
  const hooks = await WorkBuddyAuthPlugin({ client: {} });
  const loader = await hooks.auth.loader(async () => ({
    type: "oauth",
    access: "fake-access",
    uid: "fixture",
    expires: Date.now() + 3600_000,
  }));
  const res = await loader.fetch("https://copilot.tencent.com/v2/chat/completions", {
    method: "POST",
    body: JSON.stringify({
      model: "deepseek-v4.1-flash",
      stream: true,
      messages: [{ role: "user", content: "hello" }],
    }),
  });
  assert.equal(res.status, 200);
  const received = sseData(await res.text()).flatMap((x) => x.choices?.map((c) => c.delta) ?? []);
  assert.deepEqual(received, [
    { reasoning_content: "some " },
    { reasoning_content: "thoughts" },
    { tool_calls: [call] },
  ]);
});
