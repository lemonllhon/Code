import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor as load } from "./vendor-test-support.js";

const nodeSchema = {
  type: "object",
  properties: { next: { $ref: "#/$defs/node" }, label: { type: "string" } },
  required: ["next", "label"],
};
const recursive = {
  type: "object",
  properties: { head: { $ref: "#/$defs/node" } },
  $defs: { node: nodeSchema },
};

test("CommandCode, Factory and Zed Gemini keep unrelated required fields while breaking a recursive required edge", async () => {
  const { googleSchema } = await load("commandcode/index.mjs", ["googleSchema"]);
  const { geminiBody } = await load("factory/index.mjs", ["geminiBody"]);
  const tools = [{ functionDeclarations: [{ name: "list", parametersJsonSchema: recursive }] }];
  const sent = JSON.parse(geminiBody("gemini", JSON.stringify({ tools, contents: [] })));
  const { providerRequest } = await load("zed/index.mjs", ["providerRequest"]);
  const zed = providerRequest(
    "gemini",
    { contents: [], tools: structuredClone(tools) },
    "gemini",
  ).req;
  for (const result of [
    googleSchema(recursive),
    sent.tools[0].functionDeclarations[0].parametersJsonSchema,
    zed.tools[0].functionDeclarations[0].parametersJsonSchema,
  ])
    assert.deepEqual(result.$defs.node.required, ["label"]);
  assert.deepEqual(nodeSchema.required, ["next", "label"]);
});

test("Grok replay assigns unique stable item ids and preserves tool call pairing", async () => {
  const { rewrite } = await load("grok/index.mjs", ["rewrite"]);
  const input = [
    { type: "message", id: "ctc_a", role: "user", content: "hi" },
    { type: "custom_tool_call", call_id: "call_a", name: "demo", input: "ok" },
    { type: "tool_search_call", call_id: "call_b" },
    { type: "tool_search_output", call_id: "call_b" },
  ];
  const body = JSON.stringify({ input });
  const sent = JSON.parse(rewrite(body)).input;
  assert.deepEqual(JSON.parse(rewrite(body)).input, sent);
  assert.equal(sent[0].id, "ctc_a");
  assert.ok(sent.every((item) => typeof item.id === "string" && item.id.length));
  assert.equal(new Set(sent.map((item) => item.id)).size, sent.length);
  assert.deepEqual(
    sent.map((item) => item.call_id),
    input.map((item) => item.call_id),
  );
});

test("MiMo temporary HTML and incomplete JSON from the account service preserve sign-in", async (t) => {
  const { session, Lapsed } = await load("mimo/index.mjs", ["session", "Lapsed"]);
  for (const [status, body] of [
    [502, "<html>Gateway Error"],
    [200, '{"code":0,"data":'],
  ]) {
    t.mock.method(globalThis, "fetch", async () => new Response(body, { status }));
    await assert.rejects(
      session({ userId: "fixture" }, "https://fixture.example/api"),
      (e) => e instanceof Error && !(e instanceof Lapsed),
    );
    t.mock.restoreAll();
  }
});

test("Devin Connect EOF without a closing frame reports truncation", async () => {
  const { events } = await load("devin/index.mjs", ["events"]);
  const frames = (async function* () {})();
  const first = await events(frames).next();
  assert.equal(first.value.error.status, 502);
  assert.match(first.value.error.message, /EOF|cut short|broke off/i);
});

test("Zen offline bootstrap excludes retired models", async () => {
  const { bootstrapProvider } = await load("zen-free/models.mjs");
  assert.ok(Object.keys(bootstrapProvider.models).length);
  for (const id of ["cat-jam-free", "space-bunny-free", "step-5-preview-free"])
    assert.equal(bootstrapProvider.models[id], undefined);
});

test("Devin partial tool arguments cannot produce a successful tool finish", async () => {
  const { events } = await load("devin/index.mjs", ["events"]);
  // 一个 Connect 消息中的 protobuf tool.name 和不完整的 JSON 参数，随后连接直接关闭。
  const fields = Buffer.from([0x32, 8, 0x12, 3, 102, 111, 111, 0x1a, 1, 123]);
  async function* frames() {
    yield { data: fields };
  }
  const received = await Array.fromAsync(events(frames()));
  assert.equal(received[0].tool.name, "foo");
  assert.equal(received[1].args.text, "{");
  assert.equal(received.at(-1).error.status, 502);
  assert.ok(received.every((event) => !event.stop));
});

test("Devin truncated text stays unsuccessful for Runtime recovery", async () => {
  const { events } = await load("devin/index.mjs", ["events"]);
  async function* frames() {
    yield { data: Buffer.from([0x1a, 2, 111, 107]) };
  }
  const parts = await Array.fromAsync(events(frames()));
  assert.equal(parts[0].text, "ok");
  assert.equal(parts[1].error.status, 502);
  assert.equal(parts[1].cutShort, undefined);
});

test("Zen rejects ambiguous declared tool names before dispatch in all supported protocols", async () => {
  const { normalizeTools } = await load("zen-free/provider.mjs", ["normalizeTools"]);
  for (const protocol of ["chat", "responses", "anthropic"]) {
    const tool =
      protocol === "chat" ? { type: "function", function: { name: "lookup" } } : { name: "lookup" };
    assert.throws(() => normalizeTools({ tools: [tool, tool] }, protocol), /duplicate tool name/i);
  }
  assert.throws(
    () =>
      normalizeTools(
        { tools: [{ function: { name: "lookup" } }], functions: [{ name: "lookup" }] },
        "chat",
      ),
    /duplicate tool name/i,
  );
});
