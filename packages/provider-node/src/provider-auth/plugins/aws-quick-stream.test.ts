import assert from "node:assert/strict";
import test from "node:test";
import { quickFixture, type QuickReply } from "./aws-quick-test-support.js";

test("Quick large images follow the bounded upload/DLP/file-delivery flow before one user message", async (t) => {
  const f = await quickFixture(t, {
    http: async (request, response, body) => {
      let data;
      if (request.url!.includes("upload-attachment")) data = { attachmentId: "fixture-attachment" };
      if (request.url!.includes("attachment-dlp-status"))
        data = { dlpJobStatus: "COMPLETED", policyAction: "ALLOW" };
      if (request.url!.includes("qbs-event") && JSON.parse(body).eventType === "invokeAgent")
        data = {
          eventResponse: {
            invokeAgentResponse: {
              api_response: { status: 200, body: { path: "/fixture/image.png" } },
            },
          },
        };
      if (!data) return false;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(data));
      return true;
    },
  });
  const image = "data:image/png;base64," + Buffer.alloc(90000, 1).toString("base64");
  const response = await f.driver.fetch(
    f.request([
      {
        role: "user",
        content: [
          { type: "text", text: "inspect" },
          { type: "image_url", image_url: { url: image } },
        ],
      },
    ]),
    f.context,
  );
  assert.equal(response.status, 200, await response.clone().text());
  await response.text();
  assert.equal(f.turns.length, 1);
  assert.match(JSON.stringify(f.turns[0]!.attachments), /fixture-attachment/);
  const delivery = JSON.parse(f.requests.find((r) => r.url.endsWith("qbs-event"))!.body);
  assert.match(delivery.eventBody.invokeAgent.path, /^files\/upload\/[a-f0-9-]+$/);
  assert.equal(
    delivery.eventBody.invokeAgent.outpostId,
    f.packets.find((p) => p.type === "session_connect")!.payload.outpostId,
  );
});

test("Quick SSE preserves text, reasoning, cache writes and final completion without protocol notes in history", async (t) => {
  const f = await quickFixture(t, {
    reply: () => [
      { type: "status", payload: { status: "working" } },
      { type: "thinking_delta", payload: { delta: "fixture reasoning" } },
      { type: "text_delta", payload: { delta: "visible answer" } },
      {
        type: "turn_usage",
        payload: {
          input_tokens: 10,
          cache_read_tokens: 5,
          cache_write_tokens: 3,
          output_tokens: 2,
          context_window: 1000000,
          resolved_model_id: "fixture-model",
        },
      },
      { type: "message_complete", payload: {} },
    ],
  });
  const response = await f.driver.fetch(
    f.request([{ role: "user", content: "answer" }], {
      stream: true,
      stream_options: { include_usage: true },
    }),
    f.context,
  );
  assert.equal(response.status, 200, await response.clone().text());
  const wire = await response.text();
  assert.match(wire, /visible answer/);
  assert.match(wire, /fixture reasoning/);
  assert.match(wire, /\[DONE\]/);
  assert.doesNotMatch(wire, /working/);
  const events = wire
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)));
  const usage = events.find((event) => event.usage)?.usage;
  assert.equal(usage.prompt_tokens, 18);
  assert.equal(usage.prompt_tokens_details.cache_write_tokens, 3);
  assert.equal(usage.context_window, 1000000);
  assert.equal(f.turns.length, 1);
});

test("Quick inline images arrive and edits to a previous image cannot reuse old server history", async (t) => {
  const f = await quickFixture(t);
  const part = (value: string) => ({
    type: "image_url",
    image_url: { url: "data:image/png;base64," + Buffer.from(value).toString("base64") },
  });
  const firstMessage = {
    role: "user",
    content: [{ type: "text", text: "inspect image" }, part("image-a")],
  };
  const first = await f.driver.fetch(f.request([firstMessage]), f.context);
  assert.equal(first.status, 200, await first.clone().text());
  const answer = (await first.json()) as QuickReply;
  assert.ok(Array.isArray(f.turns[0]!.attachments));
  assert.match(
    JSON.stringify(f.turns[0]!.attachments),
    new RegExp(Buffer.from("image-a").toString("base64")),
  );
  const edited = {
    ...firstMessage,
    content: [{ type: "text", text: "inspect image" }, part("image-b")],
  };
  const next = await f.driver.fetch(
    f.request([edited, answer.choices[0]!.message, { role: "user", content: "next" }]),
    f.context,
  );
  assert.equal(next.status, 200, await next.clone().text());
  await next.text();
  assert.notEqual(f.turns[0]!.thread_id, f.turns[1]!.thread_id);
});

test("Quick tool parameter edits and schema changes cannot match an older thread", async (t) => {
  const f = await quickFixture(t, {
    reply: () => [
      {
        type: "text_delta",
        payload: { delta: '<tool_call>{"name":"lookup","arguments":{"path":"one"}}</tool_call>' },
      },
      { type: "message_complete", payload: {} },
    ],
  });
  const tool = {
    type: "function",
    function: {
      name: "lookup",
      description: "lookup",
      parameters: { type: "object", properties: { path: { type: "string" } } },
    },
  };
  const user = { role: "user", content: "read" };
  const first = await f.driver.fetch(f.request([user], { tools: [tool] }), f.context);
  const result = (await first.json()) as QuickReply;
  const message = structuredClone(result.choices[0]!.message);
  message.tool_calls![0]!.function.arguments = '{"path":"edited"}';
  const second = await f.driver.fetch(
    f.request([user, message, { role: "user", content: "next" }], { tools: [tool] }),
    f.context,
  );
  await second.text();
  assert.notEqual(f.turns[0]!.thread_id, f.turns[1]!.thread_id);
  const schemaChanged = await f.driver.fetch(
    f.request([user, result.choices[0]!.message, { role: "user", content: "next" }], {
      tools: [{ ...tool, function: { ...tool.function, description: "changed schema" } }],
    }),
    f.context,
  );
  await schemaChanged.text();
  assert.notEqual(f.turns[0]!.thread_id, f.turns[2]!.thread_id);
});
