import assert from "node:assert/strict";
import test from "node:test";
import { extractCarriedRetryAfterMs, MAX_RATE_LIMIT_DELAY_MS } from "@lcode/provider";
import { sseData } from "./common.js";
import { buildOpenAiNonStreamFailureResponse } from "./openai-request.js";
import { googleToolSchema } from "./google-schema.js";
import { autoRequest, prepareCopilotRequestBody } from "./copilot-auto-request.js";

test("R05 extractCarriedRetryAfterMs parses JSON/SSE embedded headers with safety cap", () => {
  assert.equal(
    extractCarriedRetryAfterMs({
      type: "error",
      error: { message: "overloaded" },
      headers: { "retry-after": "371" },
    }),
    371_000,
  );
  assert.equal(
    extractCarriedRetryAfterMs({
      response: { error: { headers: { "Retry-After-Ms": 1250 } } },
    }),
    1250,
  );
  assert.equal(
    extractCarriedRetryAfterMs(
      JSON.stringify({ error: { headers: { "retry-after": "99999999" } } }),
    ),
    MAX_RATE_LIMIT_DELAY_MS,
  );
  assert.equal(extractCarriedRetryAfterMs({ error: { message: "no wait" } }), undefined);
});

test("R05 buildOpenAiNonStreamFailureResponse preserves real status, code, message, and retry-after headers", async () => {
  const rateLimited = buildOpenAiNonStreamFailureResponse({
    type: "response.failed",
    headers: { "retry-after": "42" },
    response: {
      error: {
        code: "rate_limit_exceeded",
        type: "rate_limit_error",
        message: "Rate limit hit",
      },
    },
  });
  assert.equal(rateLimited.status, 429);
  assert.equal(rateLimited.headers.get("retry-after"), "42");
  const rlBody = (await rateLimited.json()) as { error: { code: string; message: string } };
  assert.equal(rlBody.error.code, "rate_limit_exceeded");
  assert.equal(rlBody.error.message, "Rate limit hit");

  const overloaded = buildOpenAiNonStreamFailureResponse({
    type: "error",
    error: { code: "server_overloaded", message: "Busy", headers: { "retry-after-ms": 5000 } },
  });
  assert.equal(overloaded.status, 529);
  assert.equal(overloaded.headers.get("retry-after-ms"), "5000");

  const ctxErr = buildOpenAiNonStreamFailureResponse({
    type: "response.failed",
    response: { error: { code: "context_length_exceeded", message: "Too long" } },
  });
  assert.equal(ctxErr.status, 400);
});

test("R06 googleToolSchema normalizes uppercase Gemini schema types in scalar and union positions", () => {
  const normalized = googleToolSchema({
    type: "OBJECT",
    properties: {
      name: { type: "STRING" },
      count: { type: ["INTEGER", "NULL"] },
      emptyOnly: { type: ["NULL"] },
      tags: { type: "ARRAY", items: { type: "STRING" } },
      nested: { anyOf: [{ type: "BOOLEAN" }, { type: "NULL" }] },
    },
    required: ["name"],
  });
  assert.equal(normalized.type, "object");
  const props = normalized.properties as Record<string, Record<string, unknown>>;
  assert.equal(props.name?.type, "string");
  assert.equal(props.count?.type, "integer");
  assert.equal(props.count?.nullable, true);
  assert.equal(props.emptyOnly?.nullable, true);
  assert.equal(props.tags?.type, "array");
  assert.equal((props.tags?.items as Record<string, unknown>)?.type, "string");
  assert.equal(props.nested?.type, "boolean");
  assert.equal(props.nested?.nullable, true);
});

test("R06 Copilot strips temperature/top_p for GPT-5/6/o3 reasoning turns while keeping none & GPT-4.1", () => {
  const gpt6 = prepareCopilotRequestBody(
    JSON.stringify({
      model: "gpt-6-luna",
      temperature: 0.2,
      top_p: 0.9,
      reasoning: { effort: "medium" },
      input: "hi",
    }),
    "/responses",
  );
  assert.equal("temperature" in gpt6, false);
  assert.equal("top_p" in gpt6, false);

  const gpt6None = prepareCopilotRequestBody(
    JSON.stringify({
      model: "gpt-6-luna",
      temperature: 0.2,
      top_p: 0.9,
      reasoning: { effort: "none" },
      input: "hi",
    }),
    "/responses",
  );
  assert.equal(gpt6None.temperature, 0.2);
  assert.equal(gpt6None.top_p, 0.9);

  const gpt41 = autoRequest(
    { model: "gpt-4.1", temperature: 0.3, top_p: 0.8, messages: [{ role: "user", content: "hi" }] },
    "gpt-4.1",
    "openai-chat-completions",
  );
  assert.equal(gpt41.body.temperature, 0.3);
});

test("R06 sseData parses >2 MiB multi-line SSE JSON with strings containing braces in linear time", async () => {
  const lines: string[] = [
    'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_big","tools":[\n',
  ];
  let total = lines[0]!.length;
  while (total < 2 * 1024 * 1024) {
    const row = 'data:   {"name":"tool","description":"Reads {\\"id\\": [1]} or }]\\\\"},\n';
    lines.push(row);
    total += row.length;
  }
  lines.push(
    'data:   {"name":"last"}\ndata: ],\ndata: "usage":{"input_tokens":313185,"output_tokens":107}}}\n',
  );
  // Second event directly after without blank separator to verify brace-depth completion
  lines.push(
    'data: {"type":"response.completed","response":{"id":"resp_next","usage":{"input_tokens":9,"output_tokens":2}}}\n',
  );
  const full = lines.join("");
  const bytes = new TextEncoder().encode(full);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const step = 32_768;
      for (let i = 0; i < bytes.byteLength; i += step) {
        controller.enqueue(bytes.subarray(i, Math.min(bytes.byteLength, i + step)));
      }
      controller.close();
    },
  });
  const start = performance.now();
  const events: Record<string, unknown>[] = [];
  for await (const ev of sseData(stream)) events.push(ev);
  const elapsedMs = performance.now() - start;
  assert.equal(events.length, 2);
  assert.equal((events[0]!.response as { id: string }).id, "resp_big");
  assert.equal((events[1]!.response as { id: string }).id, "resp_next");
  assert.ok(elapsedMs < 5_000, `expected linear-time parse, took ${elapsedMs}ms`);
});
