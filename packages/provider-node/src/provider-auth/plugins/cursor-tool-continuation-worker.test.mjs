import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { createServer as createH2Server } from "node:http2";
import { createPluginAuthFixtureDriver } from "../plugins.ts";
import { loadPatchedVendor, sseData } from "./vendor-test-support.ts";

for (const [name, finalCount] of [
  ["measured final step with retransmission", true],
  ["estimated final step", false],
]) {
  test(
    `Cursor real Worker preserves its H2 Run and settles the ${name} once`,
    { timeout: 15000 },
    continuationFixture(finalCount),
  );
}

test(
  "Cursor Worker authorizes one search within budget, rejects the next and emits only its completed source",
  { timeout: 15000 },
  continuationFixture(true, true),
);

function continuationFixture(finalCount, searchOnly = false) {
  return async (t) => {
    const { _internal: m } = await loadPatchedVendor("cursor/index.mjs");
    const frame = (data) => {
      const head = Buffer.alloc(5);
      head.writeUInt32BE(data.length, 1);
      return Buffer.concat([head, data]);
    };
    const pb = m.pb;
    const sessions = new Set();
    let runs = 0,
      results = 0,
      original;
    const h2 = createH2Server();
    h2.on("session", (session) => {
      sessions.add(session);
      session.once("close", () => sessions.delete(session));
    });
    h2.on("stream", (stream) => {
      runs++;
      original ??= stream;
      stream.on("error", () => {});
      stream.respond({ ":status": 200, "content-type": "application/connect+proto" });
      let buffer = Buffer.alloc(0),
        first = true;
      let searchStep = 0;
      const query = (index) => {
        const args = pb().str(1, "lookup").str(2, `search-${index}`);
        stream.write(
          frame(
            pb()
              .bytes(
                1,
                pb().bytes(
                  7,
                  pb()
                    .str(1, `search-${index}`)
                    .bytes(2, pb().bytes(18, pb().bytes(1, args))),
                ),
              )
              .done(),
          ),
        );
        stream.write(
          frame(
            pb()
              .bytes(7, pb().varint(1, index).bytes(2, pb().bytes(1, args)))
              .done(),
          ),
        );
      };
      stream.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 5 && buffer.length >= 5 + buffer.readUInt32BE(1)) {
          const size = buffer.readUInt32BE(1),
            message = buffer.subarray(5, 5 + size);
          buffer = buffer.subarray(5 + size);
          if (searchOnly) {
            if (first) {
              first = false;
              query(1);
              continue;
            }
            const reply = m.fields(message).find((f) => f.num === 6);
            if (!reply) continue;
            const value = m.fields(reply.data).find((f) => f.num === 2);
            if (!value) continue;
            searchStep++;
            const allowed = m.fields(value.data).some((f) => f.num === 1);
            assert.equal(allowed, searchStep === 1);
            const hit = pb().str(1, "fixture source").str(2, "https://example.test/release");
            const result = allowed
              ? pb().bytes(1, pb().bytes(1, hit))
              : pb().bytes(3, pb().str(1, "budget"));
            const call = pb()
              .bytes(1, pb().str(1, "lookup").str(2, `search-${searchStep}`))
              .bytes(2, result);
            stream.write(
              frame(
                pb()
                  .bytes(
                    1,
                    pb().bytes(
                      3,
                      pb().str(1, `search-${searchStep}`).bytes(2, pb().bytes(18, call)),
                    ),
                  )
                  .done(),
              ),
            );
            if (searchStep === 1) {
              query(2);
              continue;
            }
            stream.write(
              frame(
                pb()
                  .bytes(1, pb().bytes(1, pb().str(1, "done")))
                  .done(),
              ),
            );
            stream.end(
              frame(
                pb()
                  .bytes(1, pb().bytes(14, pb().varint(1, 4).varint(2, 1)))
                  .done(),
              ),
            );
            continue;
          }
          if (first) {
            first = false;
            stream.write(
              frame(
                pb()
                  .bytes(
                    2,
                    pb()
                      .varint(1, 7)
                      .bytes(11, pb().str(5, "fixture_tool").str(3, "native-fixture")),
                  )
                  .done(),
              ),
            );
            stream.write(
              frame(
                pb()
                  .bytes(1, pb().bytes(27, pb().varint(1, 1)))
                  .done(),
              ),
            );
            stream.write(
              frame(
                pb()
                  .bytes(
                    1,
                    pb().bytes(31, pb().str(1, "model-call-fixture").varint(2, 7).varint(3, 1)),
                  )
                  .done(),
              ),
            );
          }
          for (const field of m.fields(message))
            if (field.num === 2 && m.fields(field.data).some((x) => x.num === 11)) {
              results++;
              stream.write(
                frame(
                  pb()
                    .bytes(1, pb().bytes(1, pb().str(1, "fixture resumed")))
                    .done(),
                ),
              );
              if (finalCount)
                stream.write(
                  frame(
                    pb()
                      .bytes(
                        1,
                        pb().bytes(31, pb().str(1, "model-call-fixture").varint(2, 7).varint(3, 1)),
                      )
                      .done(),
                  ),
                );
              if (finalCount)
                stream.write(
                  frame(
                    pb()
                      .bytes(
                        1,
                        pb().bytes(
                          31,
                          pb().str(1, "final-model-call-fixture").varint(2, 3).varint(3, 1),
                        ),
                      )
                      .done(),
                  ),
                );
              stream.end(
                frame(
                  pb()
                    .bytes(1, pb().bytes(14, pb().varint(1, 10).varint(2, 2)))
                    .done(),
                ),
              );
            }
        }
      });
    });
    const h1 = createServer((request, response) => {
      request.resume();
      response.setHeader("content-type", "application/json");
      if (request.url.endsWith("/AvailableModels"))
        response.end(
          JSON.stringify({
            models: [
              {
                name: "grok-4.7-fast",
                clientDisplayName: "Fixture",
                contextTokenLimit: 128000,
                supportsNonMaxMode: true,
              },
            ],
          }),
        );
      else if (request.url.endsWith("/GetUsableModels"))
        response.end(JSON.stringify({ models: [{ modelId: "grok-4.7-fast" }] }));
      else response.end("{}");
    });
    await Promise.all([
      new Promise((r) => h1.listen(0, "127.0.0.1", r)),
      new Promise((r) => h2.listen(0, "127.0.0.1", r)),
    ]);
    let network = { forceDirect: true, noProxy: "fixture-a.invalid" };
    const driver = createPluginAuthFixtureDriver(
      "cursor",
      "http://127.0.0.1:" + h1.address().port,
      "http://127.0.0.1:" + h2.address().port,
      undefined,
      { resolveNetwork: async () => network },
    );
    t.after(async () => {
      await driver.dispose?.();
      for (const session of sessions) session.destroy();
      h1.closeAllConnections();
      await Promise.all([new Promise((r) => h1.close(r)), new Promise((r) => h2.close(r))]);
    });
    const access =
      "e30." +
      Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 7200 })).toString(
        "base64url",
      ) +
      ".fixture";
    const context = {
      routingSingleAttempt: true,
      read: async () => ({ type: "oauth", access, refresh: "", expires: 0 }),
      write: async () => {},
      requestSessionKey: "workspace:remote:fixture-session",
    };
    const model = (await driver.models(context))[0];
    const user = { role: "user", content: "fixture" };
    const tools = [
      {
        type: "function",
        function: { name: "fixture_tool", parameters: { type: "object", properties: {} } },
      },
    ];
    const ask = (messages, requestContext = context) =>
      driver.fetch(
        new Request(model.baseURL + "/chat/completions", {
          method: "POST",
          headers: { "x-magpie-cursor-session": "forged" },
          body: JSON.stringify({
            model: model.id,
            stream: true,
            tools,
            messages,
            ...(searchOnly ? { web_search_options: { max_uses: 1 } } : {}),
          }),
        }),
        requestContext,
      );
    const first = await ask([user]);
    assert.equal(first.status, 200);
    const chunks = sseData(await first.text());
    if (searchOnly) {
      assert.equal(runs, 1);
      assert.deepEqual(
        chunks.flatMap((chunk) => (chunk.magpie_search ? [chunk.magpie_search] : [])),
        [
          {
            query: "lookup",
            hits: [{ title: "fixture source", url: "https://example.test/release" }],
          },
        ],
      );
      assert.deepEqual(chunks.findLast((chunk) => chunk.usage)?.usage.server_tool_use, {
        web_search_requests: 1,
      });
      return;
    }
    const call = chunks
      .flatMap((x) => x.choices ?? [])
      .flatMap((x) => x.delta?.tool_calls ?? [])
      .find((x) => x.id);
    assert.ok(
      call?.id.startsWith("call_cursor_"),
      "the real native Run must return its opaque tool owner handle",
    );
    assert.equal(chunks.findLast((x) => x.usage)?.usage.prompt_tokens, 7);
    assert.equal(chunks.findLast((x) => x.usage)?.usage.completion_tokens, 1);
    network = { forceDirect: true, noProxy: "fixture-b.invalid" };
    await driver.models(context);
    assert.equal(original.destroyed, false, "a tool EOF must retain the old Worker Run");
    const history = [
      user,
      { role: "assistant", content: null, tool_calls: [call] },
      { role: "tool", tool_call_id: call.id, content: "fixture result" },
    ];
    // 另一 Host 身份只走原 stateless 历史导入，绝不借用已有 exec 写工具结果。
    const foreign = await ask(history, {
      ...context,
      requestSessionKey: "workspace:other-remote:fixture-session",
    });
    assert.equal(foreign.status, 200);
    await foreign.text();
    assert.equal(runs, 2);
    assert.equal(results, 0);
    assert.equal(original.destroyed, false);
    const beforeResume = runs;
    const resumed = await ask(history);
    assert.equal(resumed.status, 200);
    const resumedWire = await resumed.text();
    assert.match(resumedWire, /fixture resumed/);
    const finalUsage = sseData(resumedWire).findLast((x) => x.usage)?.usage;
    assert.equal(finalUsage?.prompt_tokens, 3);
    assert.equal(finalUsage?.completion_tokens, 1);
    assert.equal(finalUsage?.magpie_deferred, undefined);
    assert.equal(
      runs,
      beforeResume,
      "continuation must write the existing Run rather than start another prompt",
    );
    assert.equal(results, 1);
  };
}
