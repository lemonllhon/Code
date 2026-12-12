import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { account, fixture } from "./backport-test-support.js";
import { completeConnectReply, loadPatchedVendor } from "./vendor-test-support.js";

for (const channel of ["qoder", "qoder-cn"])
  test(`${channel} actual Worker sends the chosen billing model and short implicit budget`, async (t) => {
    const { _internal: m } = await loadPatchedVendor("qoder/index.mjs");
    let sent: Record<string, any> | undefined;
    const f = await fixture(t, channel, ({ path, body }) => {
      if (path.includes("/model/list"))
        return {
          json: {
            chat: [
              {
                key: "fixture-model",
                enable: true,
                max_input_tokens: 64000,
                minimal_version: "fixture",
                is_reasoning: true,
                thinking_config: {
                  enabled: { efforts: { low: {}, high: { is_default: true } } },
                  disabled: {},
                },
              },
            ],
          },
        };
      sent = JSON.parse(m.decodeBody(body));
      const chunk = { choices: [{ delta: { content: "fixture-answer" }, finish_reason: "stop" }] };
      return {
        headers: { "content-type": "text/event-stream" },
        text: `data: ${JSON.stringify({ statusCodeValue: 200, body: JSON.stringify(chunk) })}\n\ndata: ${JSON.stringify({ statusCodeValue: 200, body: "[DONE]" })}\n\n`,
      };
    });
    const a = account({
      type: "oauth",
      access: "fixture",
      refresh: "fixture",
      uid: "fixture-user",
      machineId: "fixture-machine",
      expires: Date.now() + 3600000,
    });
    const [model] = await f.driver.models(a.context);
    const response = await f.driver.fetch(
      new Request(model!.baseURL + "/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: model!.id,
          max_tokens: 64,
          messages: [{ role: "user", content: "fixture" }],
        }),
      }),
      a.context,
    );
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(await response.text(), /fixture-answer/);
    assert.equal(sent?.business.model_key, "fixture-model");
    assert.equal(sent?.model_config.key, "fixture-model");
    assert.equal("minimal_version" in sent!.model_config, false);
    assert.equal(sent?.parameters.enable_thinking, false);
    assert.equal(f.calls.filter((c) => !c.path.includes("/model/list")).length, 1);
    assert.equal(a.writes.length, 0);
  });

for (const stream of [false, true])
  test(`Devin actual Worker returns and replays a Claude signature (${stream})`, async (t) => {
    const { _internal: m } = await loadPatchedVendor("devin/index.mjs");
    let replayed = false;
    const f = await fixture(t, "devin", ({ path, bytes }) => {
      if (!path.includes("GetChatMessage")) return { status: 500 };
      const data = bytes[0]! & 1 ? gunzipSync(bytes.subarray(5)) : bytes.subarray(5);
      const fields = m
        .fields(data)
        .filter((v: { num: number }) => v.num === 3)
        .flatMap((v: { data: Uint8Array }) => m.fields(v.data));
      replayed ||= fields.some(
        (v: { num: number; data: Uint8Array }) =>
          v.num === 12 && Buffer.from(v.data).toString() === "fixture-signature",
      );
      return {
        headers: { "content-type": "application/connect+proto" },
        bytes: completeConnectReply(
          m.frame(new m.PB().str(9, "fixture-thought").done()),
          m.frame(new m.PB().str(10, "fixture-signature").str(21, "anthropic").done()),
          m.frame(new m.PB().str(3, "fixture-answer").varint(5, 1).done()),
        ),
      };
    });
    const a = account({ type: "api", key: "fixture-key" });
    const models = await f.driver.models(a.context);
    const model = models.find(
      (v) => v.protocol === "anthropic-messages" && v.id.includes("claude"),
    )!;
    assert.ok(model);
    const messages: unknown[] = [{ role: "user", content: "fixture" }];
    for (let turn = 0; turn < 2; turn++) {
      const response = await f.driver.fetch(
        new Request(model.baseURL.replace(/\/$/, "") + "/messages", {
          method: "POST",
          body: JSON.stringify({ model: model.id, max_tokens: 64, stream, messages }),
        }),
        a.context,
      );
      const body = await response.text();
      assert.equal(response.status, 200, body);
      assert.match(body, /fixture-signature/);
      assert.match(body, /fixture-answer/);
      messages.push(
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "fixture-thought", signature: "fixture-signature" },
            { type: "text", text: "fixture-answer" },
          ],
        },
        { role: "user", content: "continue" },
      );
    }
    assert.equal(replayed, true);
    assert.equal(f.calls.filter((c) => c.path.includes("GetChatMessage")).length, 2);
  });
