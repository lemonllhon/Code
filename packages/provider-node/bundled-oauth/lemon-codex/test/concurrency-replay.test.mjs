import assert from "node:assert/strict";
import test from "node:test";
import { createDriver } from "../index.mjs";
import { ASB_BASE_URL } from "../lib/constants.mjs";

const notification = (type, params) => ({ result: { notification: { [type]: { params } } } });
const complete = [
  notification("itemAgentMessageDelta", { delta: "answer", turnId: "turn" }),
  notification("turnCompleted", { turn: { id: "turn", status: "TURN_STATUS_COMPLETED" } }),
];
const tools = [
  { type: "function", name: "weather", parameters: { type: "object", properties: {} } },
];
const calls = ["a", "b"].map((callId) => ({
  result: {
    serverRequest: {
      itemToolCall: {
        id: { string: `req-${callId}` },
        params: { callId, turnId: "turn", tool: "weather", arguments: "{}" },
      },
    },
  },
}));
const outputs = ["a", "b"].map((call_id) => ({
  type: "function_call_output",
  call_id,
  output: "sun",
}));

function fixture(t, intercept) {
  const requests = [];
  let threads = 0;
  const driver = createDriver({
    oauth: { codex: { fresh: async () => ({ access: "fixture" }) } },
    async fetch(_, init) {
      const { method, request } = JSON.parse(init.body);
      const op = method.split("/").at(-1);
      requests.push({ op, request });
      const custom = await intercept(op, request);
      if (custom instanceof Response) return custom;
      if (op === "Prewarm") return Response.json({ thread: { id: `t-${++threads}` } });
      if (op === "AddUserMessage") return Response.json({ turn: { id: "turn" } });
      if (op === "Attach")
        return new Response((custom ?? complete).map((e) => JSON.stringify(e) + "\n").join(""), {
          headers: { "content-type": "application/x-ndjson" },
        });
      return Response.json({});
    },
  });
  t.after(() => driver.dispose());
  return {
    driver,
    requests,
    send: (input, extra = {}, context = {}) =>
      driver.fetch(
        new Request(`${ASB_BASE_URL}/v1/responses`, {
          method: "POST",
          body: JSON.stringify({ model: "test-model", tools, input, ...extra }),
        }),
        { connectionId: "test", requestSessionKey: "session", ...context },
      ),
  };
}

test("resumed tool turn survives one transient empty/dropped attach read via read-only reattach without cold replay", async (t) => {
  let attach = 0;
  const { send, requests, driver } = fixture(t, (op) => {
    if (op !== "Attach") return;
    attach++;
    if (attach === 1) return calls;
    if (attach === 2) {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("transient socket reset before delta"));
          },
        }),
        { headers: { "content-type": "application/x-ndjson" } },
      );
    }
    return complete;
  });
  await send("first");
  const resumed = await send(outputs);
  assert.equal(resumed.status, 200);
  assert.match(await resumed.text(), /answer/);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
  assert.equal(requests.filter((c) => c.op === "RespondServerRequest").length, 2);
  assert.equal(driver.hasActiveToolContinuation(), false);
});

test("detached cold replay compacts multi-megabyte CJK and escaped tool history below unary gRPC UTF-8 budget", async (t) => {
  const { send, requests } = fixture(t, () => undefined);
  const cjkChunk = '小程序页面配置与日志输出 "key": "测试中文多字节载荷"\\n'.repeat(3000);
  const heavyTurns = [{ role: "user", content: "初始问题：排查小程序并发会话问题" }];
  for (let i = 0; i < 24; i++) {
    heavyTurns.push({
      type: "function_call",
      name: "weather",
      call_id: `c_${i}`,
      arguments: '{"city":"上海"}',
    });
    heavyTurns.push({
      type: "function_call_output",
      call_id: `c_${i}`,
      output: cjkChunk,
    });
  }
  heavyTurns.push({ role: "user", content: "继续执行修复并汇报最新结果" });

  const res = await send(heavyTurns, {}, { allowDetachedToolContinuation: true });
  assert.equal(res.status, 200);
  const addReq = requests.findLast((c) => c.op === "AddUserMessage").request;
  const wireBytes = Buffer.byteLength(JSON.stringify(addReq), "utf8");
  assert.ok(
    wireBytes < 3_200_000,
    `expected cold-replay AddUserMessage UTF-8 bytes < 3.2 MB (under 4 MiB gRPC limit), got ${wireBytes}`,
  );
  const serializedText = addReq.input.values[0].text.text;
  assert.match(serializedText, /初始问题：排查小程序并发会话问题/);
  assert.match(serializedText, /继续执行修复并汇报最新结果/);
});

test("protocol error responses attach request/model/key routing scopes and classify gRPC FAILED_PRECONDITION as 400", async (t) => {
  let mode = "502";
  const { send } = fixture(t, (op) => {
    if (op !== "AddUserMessage") return;
    if (mode === "502") return Response.json({ message: "upstream stream reset" }, { status: 502 });
    if (mode === "503") return Response.json({ code: 14, message: "unavailable" }, { status: 200 });
    if (mode === "429")
      return Response.json({ code: 8, message: "rate limit exceeded" }, { status: 200 });
    return Response.json({ code: 9, message: "thread precondition failed" }, { status: 200 });
  });

  const r502 = await send("first");
  assert.equal(r502.status, 502);
  assert.equal(r502.headers.get("x-lcode-rate-limit-scope"), "request");
  assert.equal(r502.headers.get("x-lcode-driver-error-code"), "server_error");

  mode = "503";
  const r503 = await send("first");
  assert.equal(r503.status, 503);
  assert.equal(r503.headers.get("x-lcode-rate-limit-scope"), "model");

  mode = "429";
  const r429 = await send("first");
  assert.equal(r429.status, 429);
  assert.equal(r429.headers.get("x-lcode-rate-limit-scope"), "key");

  mode = "precondition";
  const r400 = await send("first");
  assert.equal(r400.status, 400);
  assert.equal(r400.headers.get("x-lcode-rate-limit-scope"), null);
});
