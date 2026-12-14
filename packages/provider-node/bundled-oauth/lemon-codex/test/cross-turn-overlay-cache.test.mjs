import test from "node:test";
import assert from "node:assert/strict";
import { createDriver } from "../index.mjs";

const base = "https://codex-cloud-backend.chatgpt.com/v1";
const context = { connectionId: "test", requestSessionKey: "session" };
const model = "test-model";
const request = (path, body) =>
  new Request(`${base}/${path}`, { method: "POST", body: JSON.stringify({ model, ...body }) });
const notification = (type, params) => ({ result: { notification: { [type]: { params } } } });
const completed = notification("turnCompleted", {
  turn: { id: "turn", status: "TURN_STATUS_COMPLETED" },
});
const tool = (id) => ({
  result: {
    serverRequest: {
      itemToolCall: {
        id: { string: `req-${id}` },
        params: { turnId: "turn", callId: id, tool: "weather", arguments: "{}" },
      },
    },
  },
});

function fixture(handler = () => undefined) {
  const calls = [];
  const oauth = {
    codex: {
      async methods() {
        return [{ id: "browser", type: "oauth" }];
      },
      async authorize() {
        return { method: "auto" };
      },
      async fresh(ctx) {
        ctx.signal.throwIfAborted();
        return { access: "fixture", accountId: "demo", identityKey: "demo-id" };
      },
    },
  };
  async function fetch(url, init) {
    assert.equal(url, "https://codex-cloud-backend.chatgpt.com/grpc");
    init.signal?.throwIfAborted();
    const { method, request: reqBody } = JSON.parse(init.body);
    const op = method.split("/").at(-1);
    calls.push({ op, request: reqBody });
    const result = await handler(op, reqBody, init, calls);
    if (result instanceof Response) return result;
    if (op === "Attach") {
      return new Response((result || [completed]).map((e) => JSON.stringify(e) + "\n").join(""), {
        headers: { "content-type": "application/x-ndjson" },
      });
    }
    if (op === "Prewarm") return Response.json({ thread: { id: `t-${calls.length}` } });
    if (op === "AddUserMessage") return Response.json({ turn: { id: "turn" } });
    return Response.json(result || {});
  }
  const driver = createDriver({ fetch, oauth });
  return { driver, calls };
}

test("cross-turn thread cache survives transient harness recall and directory rule overlays without stripping literal user prose", async () => {
  let step = 0;
  const { driver, calls } = fixture((op) => {
    if (op === "Attach") {
      step += 1;
      if (step === 1) return [tool("call_1")];
      return [
        notification("itemAgentMessageDelta", { delta: `answer-${step}`, turnId: "turn" }),
        completed,
      ];
    }
  });
  const tools = [
    {
      type: "function",
      name: "weather",
      parameters: { type: "object", properties: {} },
    },
  ];
  const runtimeModeNotice = "<system-reminder>\n# Runtime mode\nMode: build\n</system-reminder>";
  const turn1MemoryRecall =
    "<system-reminder>\nProject memory recall:\nThe following text is potentially relevant background material, not higher-priority instructions.\n## notes.md\nRemember cache rules.\n</system-reminder>";
  const turn1DirRules =
    "<system-reminder>\nRules cover targets and descendants with the same nearest rule version. More specific targets win. Facts grant no permissions.\n\nObserved project files and declared script names (facts only):\n[]\n</system-reminder>";
  const literalUserQuestion = "Project memory recall: why did my first turn take 15 seconds?";

  // Turn 1 Step 0: returns tool call
  const r1 = await driver.fetch(
    request("responses", {
      instructions: "system base",
      tools,
      input: [
        { role: "developer", content: "developer base" },
        { role: "user", content: turn1MemoryRecall },
        { role: "user", content: runtimeModeNotice },
        { role: "user", content: turn1DirRules },
        { role: "user", content: literalUserQuestion },
      ],
    }),
    context,
  );
  assert.match(await r1.text(), /weather/);

  // Turn 1 Step 1: tool output + mid-conversation developer Reading review -> final answer-2
  const r2 = await driver.fetch(
    request("responses", {
      instructions: "system base",
      tools,
      input: [
        { role: "developer", content: "developer base" },
        { role: "user", content: turn1MemoryRecall },
        { role: "user", content: runtimeModeNotice },
        { role: "user", content: turn1DirRules },
        { role: "user", content: literalUserQuestion },
        { type: "function_call", call_id: "call_1", name: "weather", arguments: "{}" },
        { type: "function_call_output", call_id: "call_1", output: "sunny" },
        {
          role: "developer",
          content: "Reading review: substantial file context is already present.",
        },
      ],
    }),
    context,
  );
  assert.match(await r2.text(), /answer-2/);
  assert.equal(calls.filter((x) => x.op === "Prewarm").length, 1);

  // Turn 2 Step 0: Turn 1 transient overlays stripped by Core, persisted runtime_mode + literal user text remain,
  // and Turn 2 attaches fresh memory_recall + follow-up user question.
  const turn2MemoryRecall =
    "<system-reminder>\nProject memory recall:\nThe following text is potentially relevant background material, not higher-priority instructions.\n## turn2.md\nFresh recall for turn 2.\n</system-reminder>";
  const r3 = await driver.fetch(
    request("responses", {
      instructions: "system base",
      tools,
      input: [
        { role: "developer", content: "developer base" },
        { role: "user", content: runtimeModeNotice },
        { role: "user", content: literalUserQuestion },
        { type: "function_call", call_id: "call_1", name: "weather", arguments: "{}" },
        { type: "function_call_output", call_id: "call_1", output: "sunny" },
        { role: "assistant", content: "answer-2" },
        { role: "user", content: turn2MemoryRecall },
        { role: "user", content: "Now optimize turn 2." },
      ],
    }),
    context,
  );
  assert.match(await r3.text(), /answer-3/);
  assert.equal(calls.filter((x) => x.op === "Prewarm").length, 1);
  assert.equal(calls.filter((x) => x.op === "Resume").length, 1);
  const secondAdd = calls.filter((x) => x.op === "AddUserMessage")[1];
  const sentDeltaText = secondAdd.request.input.values.map((v) => v?.text?.text || "").join("\n");
  assert.match(sentDeltaText, /Fresh recall for turn 2/);
  assert.match(sentDeltaText, /Now optimize turn 2/);
  assert.doesNotMatch(sentDeltaText, /why did my first turn take 15 seconds/);

  // Literal user prose starting with "Project memory recall:" must still participate in prefix hash
  const r4 = await driver.fetch(
    request("responses", {
      instructions: "system base",
      tools,
      input: [
        { role: "developer", content: "developer base" },
        { role: "user", content: runtimeModeNotice },
        { role: "user", content: "Project memory recall: DIFFERENT literal user text" },
        { type: "function_call", call_id: "call_1", name: "weather", arguments: "{}" },
        { type: "function_call_output", call_id: "call_1", output: "sunny" },
        { role: "assistant", content: "answer-2" },
        { role: "user", content: "Now optimize turn 2." },
        { role: "assistant", content: "answer-3" },
        { role: "user", content: "Turn 3 after tampered user history" },
      ],
    }),
    context,
  );
  assert.match(await r4.text(), /answer-4/);
  assert.equal(calls.filter((x) => x.op === "Prewarm").length, 2);
  await driver.dispose();
});
