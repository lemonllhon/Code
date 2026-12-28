import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { account, fixture } from "./backport-test-support.js";

test("WorkBuddy restores only this Chat request's verified budget alias in 11133 limits", async (t) => {
  const rejected = {
    code: 11133,
    msg: "Invalid request parameters",
    extError: { param: "max_tokens", message: "max_tokens: maximum is 512" },
  };
  let rejection = rejected;
  const chat = "/v2/chat/completions";
  const native = "/v1/messages";
  const f = await fixture(t, "workbuddy", ({ path }) =>
    path === chat || path === native ? { status: 400, json: rejection } : { json: {} },
  );
  const a = account({
    type: "oauth",
    uid: "fixture",
    access: "fixture",
    refresh: "fixture",
    expires: Date.now() + 3600_000,
  });
  const alias = { max_completion_tokens: 1024 };
  const original = { max_tokens: 1024 };
  const renamed = /max_completion_tokens: maximum is 512/;
  const unchanged = /max_tokens: maximum is 512/;
  const cases = [
    [chat, alias, renamed],
    [chat, original, unchanged],
    [chat, { ...alias, max_tokens: 2048 }],
    [chat, { ...alias, max_output_tokens: 1024 }],
    [chat, { max_completion_tokens: "1024" }],
    [chat, { max_completion_tokens: -1 }],
    [chat, { max_completion_tokens: 1024.5 }],
    [chat, { max_completion_tokens: 512 }],
    [native, alias],
    [native, original, unchanged],
    [chat, alias, null, { ...rejected, param: "tools" }],
    [chat, alias, null, { ...rejected, msg: "max_tokens: maximum is 256" }],
    [
      chat,
      alias,
      null,
      { ...rejected, extError: { message: "max_completion_tokens: maximum is 512" } },
    ],
    [chat, alias, renamed],
  ];
  for (const [index, [path, budget, expected, refusal]] of cases.entries()) {
    rejection = refusal ?? rejected;
    const response = await f.driver.fetch(
      new Request("https://copilot.tencent.com" + path, {
        method: "POST",
        body: JSON.stringify({
          model: path === chat ? "deepseek-v4.1-flash" : "claude-fixture",
          messages: [{ role: "user", content: "fixture" }],
          reasoning_effort: "high",
          ...budget,
        }),
      }),
      a.context,
    );
    const posts = f.calls.filter((call) => call.path === chat || call.path === native);
    assert.equal(posts.length, index + 1);
    const post = posts.at(-1);
    const bytes = post.headers["content-encoding"] === "gzip" ? gunzipSync(post.bytes) : post.bytes;
    const sent = JSON.parse(bytes.toString());
    assert.equal(
      sent.max_tokens,
      path === chat ? (budget.max_tokens ?? budget.max_completion_tokens) : budget.max_tokens,
    );
    assert.equal(
      sent.max_completion_tokens,
      path === native ? budget.max_completion_tokens : undefined,
    );
    assert.equal(response.status, 400);
    const { error } = await response.json();
    assert.equal(error.code, 11133);
    if (expected) assert.match(error.message, expected);
    else assert.doesNotMatch(error.message, /max_completion_tokens: maximum is/);
  }
  assert.deepEqual(a.writes, []);
});

for (const [channel, origin] of [
  ["workbuddy", "https://copilot.tencent.com"],
  ["workbuddy-ai", "https://www.workbuddy.ai"],
]) {
  test(`${channel} adapts only the built-in LSP rename pattern on DeepSeek Flash Chat`, async (t) => {
    const chat = "/v2/chat/completions";
    const native = "/v1/messages";
    const flash = "deepseek-v4.1-flash";
    const identifier = String.raw`^[\p{ID_Start}_$][\p{ID_Continue}$]*$`;
    const f = await fixture(t, channel, ({ path }) =>
      path === chat || path === native
        ? { status: 400, json: { code: 11133, msg: "Invalid request parameters" } }
        : { json: {} },
    );
    const a = account({
      type: "oauth",
      uid: "fixture",
      access: "fixture",
      refresh: "fixture",
      expires: Date.now() + 3600_000,
    });
    const cases = [
      [chat, flash, identifier, true],
      [chat, flash + "-sg", identifier, true, "Target name."],
      [chat, flash, "^[a-z]+$", false],
      [chat, "glm-5.3", identifier, false],
      [native, flash, identifier, false],
    ];
    for (const [index, [path, model, pattern, adapt, description]] of cases.entries()) {
      const newName = {
        type: "string",
        pattern,
        maxLength: 128,
        ...(description && { description }),
      };
      const parameters = { type: "object", properties: { new_name: newName } };
      const tools = ["LSP", "other"].map((name) =>
        path === native
          ? { name, input_schema: parameters }
          : { type: "function", function: { name, parameters } },
      );
      const response = await f.driver.fetch(
        new Request(origin + path, {
          method: "POST",
          body: JSON.stringify({
            model,
            tools,
            max_tokens: 4096,
            messages: [{ role: "user", content: "fixture" }],
          }),
        }),
        a.context,
      );
      const posts = f.calls.filter((call) => call.path === chat || call.path === native);
      assert.equal(posts.length, index + 1);
      const post = posts.at(-1);
      const bytes =
        post.headers["content-encoding"] === "gzip" ? gunzipSync(post.bytes) : post.bytes;
      const sent = JSON.parse(bytes.toString());
      assert.equal(sent.model, model);
      assert.equal(sent.max_tokens, 4096);
      if (adapt) {
        const field = sent.tools[0].function.parameters.properties.new_name;
        assert.equal(field.pattern, undefined);
        assert.match(field.description, /Unicode identifier/);
        if (description) assert.ok(field.description.startsWith(description));
        tools[0].function.parameters = {
          type: "object",
          properties: {
            new_name: { type: "string", maxLength: 128, description: field.description },
          },
        };
      }
      assert.deepEqual(sent.tools, tools);
      assert.equal(response.status, 400);
      assert.match((await response.json()).error.message, /未指明/);
    }
    assert.deepEqual(a.writes, []);
  });

  test(`${channel} auto separates only the trailing Read image projection on the first Chat POST`, async (t) => {
    const chat = "/v2/chat/completions";
    const native = "/v1/messages";
    const f = await fixture(t, channel, ({ path }) =>
      path === chat || path === native
        ? {
            status: 400,
            json: { code: 11133, msg: "Invalid request parameters", requestId: "fixture-id" },
          }
        : { json: {} },
    );
    const a = account({
      type: "oauth",
      uid: "fixture",
      access: "fixture",
      refresh: "fixture",
      expires: Date.now() + 3600_000,
    });
    const prompt = { role: "user", content: "Check these files" };
    const call = (id) => ({
      id,
      type: "function",
      function: { name: "Read", arguments: "{}" },
    });
    const one = { role: "assistant", content: null, tool_calls: [call("a")] };
    const read = { role: "tool", tool_call_id: "a", content: "[Attached image/png: Read image]" };
    const text = { role: "tool", tool_call_id: "b", content: "File text" };
    const parallel = [{ ...one, tool_calls: [call("a"), call("b")] }, read, text];
    const image = { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } };
    const media = {
      role: "user",
      content: [{ type: "text", text: "Tool result media from Read:" }, image],
    };
    const follow = { role: "user", content: "Continue" };
    const separator = { role: "assistant", content: "" };
    const cases = [
      [chat, "auto", [one, read, media], 2],
      [chat, "auto", [...parallel, media, follow], 3],
      [chat, "auto", [one, read, separator, media]],
      [chat, "auto", [one, read, media, { role: "assistant", content: "Done" }, follow]],
      [chat, "auto", [one, read, { ...media, content: [image] }]],
      [chat, "auto", [one, read, { ...media, content: media.content.slice(0, 1) }]],
      [chat, "auto", [one, { ...read, tool_call_id: "wrong" }, media]],
      [chat, "auto", [one, { ...read, content: "File text" }, media]],
      [chat, "auto", [one, read, follow]],
      [chat, "glm-5.3", [one, read, media]],
      [native, "auto", [one, read, media]],
    ];
    for (const [index, [path, model, tail, insertAt]] of cases.entries()) {
      const response = await f.driver.fetch(
        new Request(origin + path, {
          method: "POST",
          body: JSON.stringify({ model, messages: [prompt, ...tail], max_tokens: 4096 }),
        }),
        a.context,
      );
      const posts = f.calls.filter((p) => p.path === chat || p.path === native);
      assert.equal(posts.length, index + 1);
      const post = posts.at(-1);
      const bytes =
        post.headers["content-encoding"] === "gzip" ? gunzipSync(post.bytes) : post.bytes;
      const sent = JSON.parse(bytes.toString());
      const expected = [...tail];
      if (insertAt) expected.splice(insertAt, 0, separator);
      assert.deepEqual(sent.messages.slice(-expected.length), expected, `case ${index}`);
      assert.equal(sent.max_tokens, 4096);
      const { error } = await response.json();
      assert.equal(error.code, 11133);
      assert.equal(error.request_id, "fixture-id");
      assert.match(error.message, /未指明/);
      assert.equal(error.message.includes("Read 返回的图片"), Boolean(insertAt));
      assert.doesNotMatch(error.message, /base64|File text|Continue/);
    }
    assert.deepEqual(a.writes, []);
  });

  test(`${channel} projects only safe parameter evidence from 11133 and sends once`, async (t) => {
    let rejection;
    const f = await fixture(t, channel, ({ path }) =>
      path.endsWith("/chat/completions") ? { status: 400, json: rejection } : { json: {} },
    );
    const a = account({
      type: "oauth",
      uid: "fixture",
      access: "fixture",
      refresh: "fixture",
      expires: Date.now() + 3600_000,
    });
    const rejected = { code: 11133, msg: "Invalid request parameters", requestId: "req-1" };
    const cases = [
      [
        { ...rejected, extError: { message: "tools[0].function.parameters: invalid secret-data" } },
        /工具定义/,
      ],
      [
        {
          error: {
            ...rejected,
            extError: { message: "max_tokens: Input should be less than or equal to 8192" },
          },
        },
        /max_tokens: maximum is 8192/,
      ],
      [{ ...rejected, extError: { message: "messages[2].content: invalid secret-data" } }, /消息/],
      [{ ...rejected, extError: { param: "reasoning_effort", message: "secret-data" } }, /推理/],
      [{ ...rejected, debug: "tools[0]", data: { text: "secret-data" } }, /未指明/],
      [{ ...rejected, msg: "Invalid request parameters: secret-data" }, /未指明/],
      [{ ...rejected, msg: "prompt is too long: secret-data" }, /prompt is too long/],
      [
        {
          ...rejected,
          param: "tools",
          extError: { param: "max_tokens", message: "max_tokens: maximum is 512" },
        },
        /未指明/,
      ],
      [
        { ...rejected, extError: { message: "tools[0].description: max_tokens: maximum is 512" } },
        /工具定义/,
      ],
      [{ ...rejected, extError: { message: "max_tokens: maximum is 1024.50" } }, /输出/],
    ];
    for (const [index, [body, expected]] of cases.entries()) {
      rejection = body;
      const response = await f.driver.fetch(
        new Request(origin + "/v2/chat/completions", {
          method: "POST",
          body: JSON.stringify({
            model: "deepseek-v4.1-flash",
            messages: [{ role: "user", content: "fixture" }],
            reasoning_effort: "high",
            max_tokens: 128000,
            tools: [
              { type: "function", function: { name: "read", parameters: { type: "object" } } },
            ],
          }),
        }),
        a.context,
      );
      const posts = f.calls.filter((call) => call.path.endsWith("/chat/completions"));
      assert.equal(posts.length, index + 1);
      const sent = JSON.parse(gunzipSync(posts.at(-1).bytes).toString());
      assert.equal(sent.tools[0].function.name, "read");
      assert.equal(sent.max_tokens, 128000);
      assert.equal(response.status, 400);
      const projected = await response.json();
      assert.equal(projected.error?.code, 11133);
      assert.equal(projected.error.request_id, "req-1");
      assert.match(projected.error.message, expected);
      assert.doesNotMatch(JSON.stringify(projected), /secret-data|512|1024/);
      assert.deepEqual(a.writes, []);
    }
  });
}
