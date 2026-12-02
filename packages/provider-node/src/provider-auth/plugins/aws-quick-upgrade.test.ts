import assert from "node:assert/strict";
import test from "node:test";
import { quickFixture, type QuickReply } from "./aws-quick-test-support.js";
import { encodeEvent } from "./aws-quick-test-support.js";
import { Worker } from "node:worker_threads";
import { PluginWorkerTransport } from "./transport.js";
import { PLUGIN_WORKER_SOURCE } from "./worker-source.js";
import { quickGrant } from "./aws-quick-session.mjs";
import { fixtureSession } from "./aws-quick-test-support.js";

test("Quick keeps a fragmented literal close tag and escaped quote inside tool arguments", async (t) => {
  const args = { path: 'notes "quoted" \\ </tool_call> <tool_call> 中文' };
  const wire = `before <tool_call>${JSON.stringify({ name: "read_fixture", arguments: args })}</tool_call> after`;
  const f = await quickFixture(t, {
    reply: () => [
      ...Array.from(wire, (delta) => ({ type: "text_delta", payload: { delta } })),
      { type: "message_complete" },
    ],
  });
  const tools = [
    { type: "function", function: { name: "read_fixture", parameters: { type: "object" } } },
  ];
  const response = await f.driver.fetch(
    f.request([{ role: "user", content: "fixture" }], { tools }),
    f.context,
  );
  assert.equal(response.status, 200, await response.clone().text());
  const result = ((await response.json()) as QuickReply).choices[0]!;
  assert.equal(result.finish_reason, "tool_calls");
  assert.equal(result.message.content, "before  after");
  assert.deepEqual(
    result.message.tool_calls?.map((call) => JSON.parse(call.function.arguments)),
    [args],
  );
  assert.equal(f.turns.length, 1);
});

test("Quick structured quota exhaustion is 429 without a second model dispatch", async (t) => {
  const f = await quickFixture(t, {
    reply: () => [
      {
        type: "error",
        payload: { error_type: "usage_limit", message: "allowance exhausted" },
      },
    ],
  });
  const response = await f.driver.fetch(
    f.request([{ role: "user", content: "fixture" }]),
    f.context,
  );
  assert.equal(response.status, 429);
  assert.match(await response.text(), /rate_limit_error/);
  assert.equal(f.turns.length, 1);
});

test("Quick ignores a foreign thread event when its ID is nested", async (t) => {
  const f = await quickFixture(t, {
    reply: (_payload, socket) => {
      socket.send(
        encodeEvent({ type: "text_delta", payload: { thread_id: "stale-thread", delta: "stale" } }),
      );
      return [
        { type: "text_delta", payload: { delta: "current" } },
        { type: "message_complete", payload: {} },
      ];
    },
  });
  const response = await f.driver.fetch(
    f.request([{ role: "user", content: "fixture" }]),
    f.context,
  );
  const result = (await response.json()) as QuickReply;
  assert.equal(result.choices[0]!.message.content, "current");
});

test("Quick retains the native sibling call whose arguments follow an earlier tool result", async (t) => {
  const f = await quickFixture(t, {
    reply: () => [
      { type: "tool_start", payload: { tool_name: "read_fixture", tool_id: "first" } },
      { type: "tool_start", payload: { tool_name: "read_fixture", tool_id: "second" } },
      {
        type: "tool_arguments",
        payload: { tool_name: "read_fixture", tool_id: "first", arguments: { path: "one" } },
      },
      { type: "tool_result", payload: { tool_id: "first", error: "Unknown tool" } },
      {
        type: "tool_arguments",
        payload: { tool_name: "read_fixture", tool_id: "second", arguments: { path: "two" } },
      },
      { type: "turn_usage", payload: { input_tokens: 12, output_tokens: 2 } },
    ],
  });
  const tools = [
    { type: "function", function: { name: "read_fixture", parameters: { type: "object" } } },
  ];
  const response = await f.driver.fetch(
    f.request([{ role: "user", content: "fixture" }], { tools }),
    f.context,
  );
  const result = (await response.json()) as QuickReply;
  assert.deepEqual(
    result.choices[0]!.message.tool_calls?.map((call) => JSON.parse(call.function.arguments)),
    [{ path: "one" }, { path: "two" }],
  );
  assert.equal(f.packets.filter((packet) => packet.type === "stop_generation").length, 1);
  assert.equal(f.turns.length, 1);
});

for (const idle of [false, true]) {
  test(
    `Quick early response ${idle ? "ends on idle despite keepalive" : "preserves the delayed first chunk"}`,
    { timeout: 10000 },
    async (t) => {
      let delivered = false;
      let release: () => void = () => {
        throw new Error("Missing fixture response release");
      };
      let started!: () => void;
      const received = new Promise<void>((resolve) => {
        started = resolve;
      });
      const f = await quickFixture(t, {
        reply: (payload, socket) => {
          if (idle) {
            const timer = setInterval(() => {
              socket.send(encodeEvent({ type: "keepalive", thread_id: payload.thread_id }));
              socket.send(
                encodeEvent({ type: "runs_updated", payload: { thread_id: payload.thread_id } }),
              );
            }, 20);
            t.after(() => clearInterval(timer));
          } else {
            release = () => {
              delivered = true;
              for (const event of [
                { type: "text_delta", payload: { delta: "delayed first chunk" } },
                { type: "message_complete", payload: {} },
              ])
                socket.send(encodeEvent({ ...event, thread_id: payload.thread_id }));
            };
          }
          started();
          return [];
        },
      });
      const transport = new PluginWorkerTransport(
        "aws-quick",
        f.origin,
        undefined,
        undefined,
        undefined,
        {
          worker: new Worker(PLUGIN_WORKER_SOURCE, {
            eval: true,
            execArgv: [],
            workerData: {
              channel: "aws-quick",
              fixtureOrigin: f.origin,
              awsQuickFixtureTiming: { headerWaitMs: 25, idleTimeoutMs: idle ? 150 : 2000 },
            },
            stdout: true,
            stderr: true,
          }),
        },
      );
      t.after(() => transport.dispose());
      const response = await transport.fetch(
        f.request([{ role: "user", content: "fixture" }], { stream: true }),
        f.context,
      );
      assert.equal(response.status, 200);
      assert.equal(delivered, false, "headers must arrive while the first result is pending");
      await received;
      if (!idle) release();
      const text = await response.text();
      if (idle) {
        assert.match(text, /"error"/);
        assert.match(text, /503/);
        assert.doesNotMatch(text, /"finish_reason":"stop"/);
        assert.equal(f.packets.filter((p) => p.type === "stop_generation").length, 1);
      } else {
        assert.match(text, /delayed first chunk/);
        assert.match(text, /\[DONE\]/);
      }
      assert.equal(f.turns.length, 1);
    },
  );
}

test("Quick long strict transcript sends only the new turn and regenerate/system changes open a new thread", async (t) => {
  const f = await quickFixture(t);
  const messages: unknown[] = [{ role: "system", content: "keep this instruction" }];
  for (let i = 0; i < 8; i++) {
    const latest = `round ${i}:` + "x".repeat(14000);
    messages.push({ role: "user", content: latest });
    const response = await f.driver.fetch(f.request(messages), f.context);
    assert.equal(response.status, 200, await response.clone().text());
    const answer = (await response.json()) as QuickReply;
    messages.push(answer.choices[0]!.message);
    const sent = f.turns.at(-1)!;
    assert.ok(sent.text.includes(latest));
    if (i) {
      assert.equal(sent.thread_id, f.turns[0]!.thread_id);
      assert.ok(sent.text.length < 15000);
    }
  }
  assert.ok(JSON.stringify(messages).length > 100000);
  // 再生成首轮：重发同一输入不能向已经回答过的线程重复追加 user_message。
  const original = [messages[0], messages[1]];
  const regenerated = await f.driver.fetch(f.request(original), f.context);
  assert.equal(regenerated.status, 200);
  await regenerated.text();
  assert.notEqual(f.turns.at(-1)!.thread_id, f.turns[0]!.thread_id);
  const changed = await f.driver.fetch(
    f.request([{ role: "system", content: "changed" }, messages[1]]),
    f.context,
  );
  assert.equal(changed.status, 200);
  await changed.text();
  assert.notEqual(f.turns.at(-1)!.thread_id, f.turns.at(-2)!.thread_id);
});

test("Quick native client tool is returned once, stopped, and its actual result continues the same thread", async (t) => {
  let round = 0;
  const f = await quickFixture(t, {
    reply: () =>
      ++round === 1
        ? [
            { type: "tool_start", payload: { tool_name: "read_fixture", tool_id: "native-1" } },
            {
              type: "tool_arguments",
              payload: {
                tool_name: "read_fixture",
                tool_id: "native-1",
                arguments: { path: "fixture.txt" },
              },
            },
            {
              type: "tool_arguments",
              payload: {
                tool_name: "read_fixture",
                tool_id: "native-1",
                arguments: { path: "fixture.txt" },
              },
            },
            { type: "turn_usage", payload: { input_tokens: 10, output_tokens: 2 } },
            { type: "tool_result", payload: { tool_id: "native-1", error: "Unknown tool" } },
            { type: "message_complete", payload: {} },
          ]
        : [
            { type: "text_delta", payload: { delta: "read complete" } },
            { type: "message_complete", payload: {} },
          ],
  });
  const tools = [
    {
      type: "function",
      function: {
        name: "read_fixture",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    },
  ];
  const messages: unknown[] = [{ role: "user", content: "read the file" }];
  const r = await f.driver.fetch(f.request(messages, { tools }), f.context);
  assert.equal(r.status, 200, await r.clone().text());
  const answer = (await r.json()) as QuickReply;
  const calls = answer.choices[0]!.message.tool_calls!;
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.function.name, "read_fixture");
  assert.deepEqual(JSON.parse(calls[0]!.function.arguments), { path: "fixture.txt" });
  assert.equal(answer.choices[0]!.finish_reason, "tool_calls");
  assert.equal(f.packets.filter((p) => p.type === "stop_generation").length, 1);
  messages.push(answer.choices[0]!.message, {
    role: "tool",
    tool_call_id: calls[0]!.id,
    content: "fixture file contents",
  });
  const next = await f.driver.fetch(f.request(messages, { tools }), f.context);
  assert.equal(next.status, 200, await next.clone().text());
  await next.text();
  assert.equal(f.turns.length, 2);
  assert.equal(f.turns[0]!.thread_id, f.turns[1]!.thread_id);
  assert.match(f.turns[1]!.text, /fixture\.txt/);
  assert.match(f.turns[1]!.text, /fixture file contents/);
});

test("Quick internal tool names and different case never obtain client permissions or become reasoning", async (t) => {
  const f = await quickFixture(t, {
    reply: () => [
      { type: "tool_start", payload: { tool_name: "remote_search" } },
      {
        type: "tool_arguments",
        payload: { tool_name: "READ_FIXTURE", tool_id: "other", arguments: {} },
      },
      { type: "text_delta", payload: { delta: "normal answer" } },
      { type: "message_complete", payload: {} },
    ],
  });
  const r = await f.driver.fetch(
    f.request([{ role: "user", content: "answer" }], {
      tools: [
        { type: "function", function: { name: "read_fixture", parameters: { type: "object" } } },
      ],
    }),
    f.context,
  );
  assert.equal(r.status, 200);
  const answer = (await r.json()) as QuickReply;
  assert.equal(answer.choices[0]!.message.tool_calls, undefined);
  assert.doesNotMatch(JSON.stringify(answer), /remote_search|\[Quick:/);
});

test("Quick length rejection is terminal input, not account quota exhaustion", async (t) => {
  const f = await quickFixture(t, {
    reply: () => [
      {
        type: "error",
        code: "CHAT_MESSAGE_LENGTH_EXCEEDED",
        payload: { message: "Request exceeded chat message limit of 50000 characters" },
      },
    ],
  });
  const r = await f.driver.fetch(f.request([{ role: "user", content: "fixture" }]), f.context);
  assert.equal(r.status, 400);
  assert.doesNotMatch(await r.text(), /rate_limit_error/);
  assert.equal(f.turns.length, 1);
});

test("Quick WS keeps its own byte budget and counts JSON escaping before dispatch", async (t) => {
  const f = await quickFixture(t);
  const accepted = await f.driver.fetch(
    f.request([{ role: "user", content: "a".repeat(50001) }]),
    f.context,
  );
  assert.equal(accepted.status, 200);
  await accepted.text();
  const system = "s".repeat(40000);
  const wholeSystem = await f.driver.fetch(
    f.request([
      { role: "system", content: system },
      { role: "user", content: "fixture" },
    ]),
    f.context,
  );
  assert.equal(wholeSystem.status, 200);
  await wholeSystem.text();
  assert.equal(f.turns.at(-1)!.system_prompt, system);
  const rejected = await f.driver.fetch(
    f.request([{ role: "user", content: "\u0001".repeat(16000) }]),
    f.context,
  );
  assert.equal(
    rejected.status,
    413,
    "escaped frame, not just unescaped text, must fit the WS limit",
  );
  await rejected.text();
  assert.equal(f.turns.length, 2);
});

test("Quick stable account device is sent on every socket, including a new Worker", async (t) => {
  const f = await quickFixture(t);
  for (let i = 0; i < 2; i++) {
    const r = await f.driver.fetch(f.request([{ role: "user", content: "fixture" }]), f.context);
    await r.text();
  }
  const ids = f.packets.filter((p) => p.type === "session_connect").map((p) => p.payload.outpostId);
  assert.equal(ids.length, 2);
  assert.match(String(ids[0]), /^[a-f0-9-]{36}$/i);
  assert.equal(ids[0], ids[1]);
  const stored = await f.context.read();
  assert.ok(stored);
  const g = await quickFixture(t);
  await g.context.write(stored);
  const r = await g.driver.fetch(g.request([{ role: "user", content: "cold" }]), g.context);
  await r.text();
  assert.equal(g.packets.find((p) => p.type === "session_connect")!.payload.outpostId, ids[0]);
  const other = await quickFixture(t);
  await other.context.write(quickGrant(fixtureSession("different@example.test")));
  const answer = await other.driver.fetch(
    other.request([{ role: "user", content: "other" }]),
    other.context,
  );
  assert.equal(answer.status, 200);
  await answer.text();
  assert.notEqual(
    other.packets.find((p) => p.type === "session_connect")!.payload.outpostId,
    ids[0],
  );
});

test("Quick recognizes an explicit top-level usage-limit field on the error frame", async (t) => {
  const f = await quickFixture(t, {
    reply: () => [
      { type: "error", failure_type: "usage_limit", payload: { message: "request refused" } },
    ],
  });
  const response = await f.driver.fetch(
    f.request([{ role: "user", content: "fixture" }]),
    f.context,
  );
  assert.equal(response.status, 429);
  assert.match(await response.text(), /rate_limit_error/);
  assert.equal(f.turns.length, 1);
});
