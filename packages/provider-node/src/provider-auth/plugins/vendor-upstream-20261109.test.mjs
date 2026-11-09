import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor as load } from "./vendor-test-support.ts";

test("Cline default routing adds no rejected providerOptions and explicit pin stays explicit", async () => {
  const { pinOf } = await load("cline/index.mjs", ["pinOf"]);
  assert.equal(pinOf(false, "cline-pass/deepseek-v4.1-flash", false), null);
  assert.equal(pinOf(true, "cline-pass/deepseek-v4.1-flash", false).key, "providerOptions");
});

test("Qoder output respects its actual model ceiling without mutating the caller", async () => {
  const { _internal: m } = await load("qoder/index.mjs");
  const model = m.modelInfo({
    key: "fixture",
    format: "openai",
    enable: true,
    max_output_tokens: 4096,
  });
  const request = { max_tokens: 64000, messages: [{ role: "user", content: "fixture" }] };
  assert.equal(m.qoderBody(request, model).parameters.max_tokens, 4096);
  assert.equal(request.max_tokens, 64000);
});

test("WorkBuddy declared model catalog preserves the site's output ceiling", async () => {
  const { _internal: m } = await load("workbuddy/index.mjs");
  const models = m.configModels(m.SITES.workbuddy);
  assert.equal(models["deepseek-v4.1-flash"].limit.output, 128000);
});

test("WorkBuddy branding cleanup preserves user paths, quoted names and tool facts", async () => {
  const { hideDsh } = await load("workbuddy/index.mjs", ["hideDsh"]);
  const path = "/root/DSH/Work/fixture";
  const chat = {
    system: `You are an AI agent, powered by DeepSeek Harness. Directory: ${path}`,
    messages: [
      { role: "user", content: `Read ${path} and DSH.md; explain DeepSeek Harness.` },
      { role: "tool", content: "DSH itself wrote this." },
    ],
  };
  const original = structuredClone(chat.messages);
  hideDsh(chat);
  assert.ok(chat.system.includes(path));
  assert.ok(!chat.system.includes("powered by DeepSeek Harness"));
  assert.deepEqual(chat.messages, original);
});

for (const cut of ["error", "eof"])
  test(`Grok ${cut} before its first byte returns actionable 502 without resending`, async () => {
    const { cutRetry } = await load("grok/index.mjs", ["cutRetry"]);
    let retries = 0;
    const body = new ReadableStream({
      start(controller) {
        if (cut === "error") controller.error(new Error("terminated"));
        else controller.close();
      },
    });
    const response = await cutRetry(
      new Response(body, { headers: { "content-type": "text/event-stream" } }),
      async () => {
        retries++;
        return new Response("unexpected");
      },
      { singleAttempt: true },
    );
    assert.equal(retries, 0);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, "upstream_response_incomplete");
  });

test("Devin replays unsigned reasoning only to compatible models and leaves history intact", async () => {
  const { _internal: m } = await load("devin/index.mjs");
  const chat = {
    messages: [
      { role: "user", content: "fixture question" },
      { role: "assistant", content: "fixture answer", reasoning_content: "fixture reasoning" },
      { role: "user", content: "continue" },
    ],
  };
  const original = structuredClone(chat);
  for (const model of ["swe-2", "claude-opus-4.6"]) {
    const prompts = m
      .fields(m.build(chat, model, "fixture-key"))
      .filter((f) => f.num === 3 && f.wire === 2)
      .map((f) => m.fields(f.data));
    const assistant = prompts.find((fields) => fields.some((f) => f.num === 2 && f.n === 2));
    assert.ok(assistant);
    const thinking = assistant.find((f) => f.num === 11);
    assert.equal(
      thinking ? new TextDecoder().decode(thinking.data) : undefined,
      model === "swe-2" ? "fixture reasoning" : undefined,
    );
    assert.equal(
      assistant.find((f) => f.num === 12),
      undefined,
    );
  }
  assert.deepEqual(chat, original);
});

test("Zen renames only proven rejected tool spellings, preserving name casing", async () => {
  const { servedName } = await load("zen-free/provider.mjs", ["servedName"]);
  for (const [name, served] of [
    ["run_code", "exec_program"],
    ["host_RUN_CODE", "host_EXEC_PROGRAM"],
    ["runCode", undefined],
  ])
    assert.equal(servedName(name, new Set([name])), served);
});

test("Kiro learns a spent region without changing regions inside one permit", async (t) => {
  const { ask } = await load("kiro/index.mjs", ["ask"]);
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  let posts = 0,
    reads = 0;
  globalThis.fetch = async (_url, init = {}) => {
    if (init.method !== "POST") return Response.json({ configuration: {} });
    posts++;
    return Response.json({ message: "MONTHLY_REQUEST_COUNT" }, { status: 429 });
  };
  const spent = [];
  const creds = Object.assign(
    async () => {
      reads++;
      return { token: "fixture", key: "fixture", region: "us-east-1" };
    },
    { spend: (...args) => spent.push(args) },
  );
  const result = await ask(
    creds,
    {},
    { messages: [{ role: "user", content: "fixture" }] },
    "auto",
    undefined,
    undefined,
    "fixture",
    true,
  );
  assert.equal(result.status, 429);
  assert.equal(posts, 1);
  assert.equal(reads, 1);
  assert.deepEqual(spent, [["fixture", "us-east-1"]]);
});
