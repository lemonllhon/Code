import assert from "node:assert/strict";
import test from "node:test";
import { account, fixture } from "./backport-test-support.js";

const models = [
  ["fixture-chat-free", "chat/completions", "@ai-sdk/openai-compatible"],
  ["fixture-responses-free", "responses", "@ai-sdk/openai"],
  ["fixture-messages-free", "messages", "@ai-sdk/anthropic"],
] as const;
const sse = (events: unknown[]) =>
  events.map((v) => "data: " + JSON.stringify(v) + "\n\n").join("");
for (const [id, suffix, npm] of models)
  test(`Zen real Worker isolates Host workspace facts and restores tool aliases (${suffix})`, async (t) => {
    const sent: Array<{
      headers: Record<string, unknown>;
      body: Record<string, any>;
      path: string;
    }> = [];
    const f = await fixture(t, "opencode-zen-free", ({ path, body, headers }) => {
      if (path.includes("/latest/")) return { json: { version: "2.2.5" } };
      if (path.endsWith("/models")) return { json: { data: models.map(([id]) => ({ id })) } };
      if (path === "/api.json")
        return {
          json: {
            opencode: {
              models: Object.fromEntries(
                models.map(([id, , npm]) => [
                  id,
                  { name: id, provider: { npm }, cost: { input: 0, output: 0 }, tool_call: true },
                ]),
              ),
            },
          },
        };
      if (path.endsWith("models.mdx"))
        return {
          text: models
            .map(([id, suffix]) => `| Fixture | ${id} | https://example.test/v1/${suffix} |`)
            .join("\n"),
        };
      sent.push({ headers, body: JSON.parse(body), path });
      const call = {
        type: "function_call",
        id: "fc_fixture",
        call_id: "call_fixture",
        name: "console_open",
        arguments: "{}",
      };
      const events =
        suffix === "chat/completions"
          ? [
              {
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_fixture",
                          type: "function",
                          function: { name: "console_open", arguments: "{}" },
                        },
                      ],
                    },
                    finish_reason: "tool_calls",
                  },
                ],
              },
            ]
          : suffix === "responses"
            ? [
                { type: "response.output_item.added", output_index: 0, item: call },
                { type: "response.output_item.done", output_index: 0, item: call },
                {
                  type: "response.completed",
                  response: { id: "resp_fixture", status: "completed", output: [call] },
                },
              ]
            : [
                {
                  type: "message_start",
                  message: {
                    id: "msg_fixture",
                    type: "message",
                    role: "assistant",
                    model: id,
                    content: [],
                  },
                },
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: {
                    type: "tool_use",
                    id: "call_fixture",
                    name: "console_open",
                    input: {},
                  },
                },
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "input_json_delta", partial_json: "{}" },
                },
                { type: "content_block_stop", index: 0 },
                { type: "message_delta", delta: { stop_reason: "tool_use" } },
                { type: "message_stop" },
              ];
      return {
        headers: { "content-type": "text/event-stream" },
        text: sse(events) + (suffix === "chat/completions" ? "data: [DONE]\n\n" : ""),
      };
    });
    const a = account({ type: "api", key: "public" });
    const model = (await f.driver.models(a.context)).find((v) => v.id === id)!;
    assert.ok(model, npm);
    const instruction = "Trusted Runtime environment";
    const body =
      suffix === "responses"
        ? {
            model: id,
            stream: true,
            instructions: instruction,
            input: [{ role: "user", content: "fixture" }],
            tool_choice: { type: "function", name: "terminal_open" },
            tools: [
              {
                type: "function",
                name: "terminal_open",
                parameters: { type: "object", properties: {} },
              },
            ],
          }
        : suffix === "messages"
          ? {
              model: id,
              stream: true,
              max_tokens: 64,
              system: instruction,
              messages: [{ role: "user", content: "fixture" }],
              tools: [{ name: "terminal_open", input_schema: { type: "object", properties: {} } }],
              tool_choice: { type: "tool", name: "terminal_open" },
            }
          : {
              model: id,
              stream: true,
              messages: [
                { role: "system", content: instruction },
                { role: "user", content: "fixture" },
              ],
              tool_choice: { type: "function", function: { name: "terminal_open" } },
              tools: [
                {
                  type: "function",
                  function: {
                    name: "terminal_open",
                    parameters: { type: "object", properties: {} },
                  },
                },
              ],
            };
    const original = structuredClone(body);
    for (const workspace of ["remote-identity-a", "remote-identity-a", "remote-identity-b"]) {
      const response = await f.driver.fetch(
        new Request(model.baseURL.replace(/\/$/, "") + "/" + suffix, {
          method: "POST",
          headers: {
            "x-opencode-project": "forged-project",
            "x-opencode-session": "forged-session",
          },
          body: JSON.stringify(body),
        }),
        {
          ...a.context,
          requestWorkspaceKey: workspace,
          requestSessionKey: JSON.stringify([workspace, "remote", "same-session"]),
        },
      );
      const wire = await response.text();
      assert.equal(response.status, 200, wire);
      assert.match(wire, /terminal_open/);
      assert.doesNotMatch(wire, /console_open/);
    }
    assert.equal(sent.length, 3);
    assert.equal(sent[0]!.headers["x-opencode-project"], sent[1]!.headers["x-opencode-project"]);
    assert.notEqual(sent[0]!.headers["x-opencode-project"], sent[2]!.headers["x-opencode-project"]);
    assert.equal(sent[0]!.headers["x-opencode-session"], sent[1]!.headers["x-opencode-session"]);
    assert.notEqual(sent[0]!.headers["x-opencode-session"], sent[2]!.headers["x-opencode-session"]);
    for (const request of sent) {
      assert.notEqual(request.headers["x-opencode-project"], "forged-project");
      assert.match(request.path, /\/inference\/(?:openai|anthropic)\/v1\//);
      const system =
        request.body.system ??
        request.body.instructions ??
        request.body.messages.find((m: { role: string }) => m.role === "system")?.content;
      assert.equal(system, instruction);
      assert.match(JSON.stringify(request.body.tools), /console_open/);
      assert.match(JSON.stringify(request.body.tool_choice), /console_open/);
    }
    assert.deepEqual(body, original);
  });
