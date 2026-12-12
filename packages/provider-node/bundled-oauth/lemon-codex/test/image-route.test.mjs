import assert from "node:assert/strict";
import test from "node:test";
import { createDriver } from "../index.mjs";

for (const api of ["responses", "images/edits", "images/generations"]) {
  test(`${api} selects a cloud image route before dispatch and never calls a second backend`, async (t) => {
    const calls = [];
    const driver = createDriver({
      oauth: { codex: { fresh: async () => ({ access: "fixture" }) } },
      fetch: async (_url, { body }) => {
        const { method, request } = JSON.parse(body);
        const op = method?.split("/").at(-1);
        calls.push({ op, request });
        if (op === "Prewarm") return Response.json({ thread: { id: "t" } });
        if (op === "Attach") {
          const events = [
            {
              itemCompleted: {
                params: { item: { imageGeneration: { result: "AAAA", revisedPrompt: "blue" } } },
              },
            },
            {
              turnCompleted: { params: { turn: { id: "turn", status: "TURN_STATUS_COMPLETED" } } },
            },
          ];
          return new Response(
            events
              .map((notification) => JSON.stringify({ result: { notification } }) + "\n")
              .join(""),
            { headers: { "content-type": "application/x-ndjson" } },
          );
        }
        return Response.json({ turn: { id: "turn" } });
      },
    });
    t.after(() => driver.dispose());
    const body = {
      model: "gpt-image-2",
      ...(api === "responses"
        ? { input: "draw" }
        : {
            prompt: "draw",
            size: "1024x1024",
            quality: "high",
            background: "transparent",
            ...(api === "images/edits" ? { image: "data:image/png;base64,BBBB" } : {}),
          }),
    };
    const r = await driver.fetch(
      new Request(`https://codex-cloud-backend.chatgpt.com/v1/${api}`, {
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          "x-codex-image-route": "aeon",
          "x-codex-image-backend": "gpt-6.2-astra",
          "x-codex-service-tier": "priority",
        },
      }),
      { connectionId: "test" },
    );
    const text = await r.text();
    assert.equal(r.status, 200, text);
    assert.match(text, /AAAA/);
    if (api !== "responses") {
      const payload = JSON.parse(text);
      for (const key of ["size", "quality", "background"]) assert.equal(payload[key], body[key]);
    }
    assert.deepEqual(
      calls.map((c) => c.op),
      ["Prewarm", "Attach", "AddUserMessage"],
    );
    const add = calls.at(-1).request;
    assert.equal(add.model, "gpt-6.2-astra");
    assert.equal(add.serviceTier.string, "fast");
    if (api === "images/edits") assert.match(JSON.stringify(add.input), /BBBB/);
  });
}

for (const [message, status, code] of [
  ["Cannot generate due to content policy", 400, "content_policy_violation"],
  ["No image returned", 502, "image_generation_empty"],
]) {
  test(`cloud image turn without a result reports ${code} once`, async (t) => {
    const calls = [];
    const driver = createDriver({
      oauth: { codex: { fresh: async () => ({ access: "fixture" }) } },
      fetch: async (_url, { body }) => {
        const op = JSON.parse(body).method.split("/").at(-1);
        calls.push(op);
        if (op === "Prewarm") return Response.json({ thread: { id: "t" } });
        if (op === "Attach") {
          const events = [
            { itemAgentMessageDelta: { params: { turnId: "turn", delta: message } } },
            {
              turnCompleted: { params: { turn: { id: "turn", status: "TURN_STATUS_COMPLETED" } } },
            },
          ];
          return new Response(
            events
              .map((notification) => JSON.stringify({ result: { notification } }) + "\n")
              .join(""),
            {
              headers: { "content-type": "application/x-ndjson" },
            },
          );
        }
        return Response.json({ turn: { id: "turn" } });
      },
    });
    t.after(() => driver.dispose());
    const response = await driver.fetch(
      new Request("https://codex-cloud-backend.chatgpt.com/v1/images/generations", {
        method: "POST",
        body: JSON.stringify({ prompt: "draw" }),
        headers: { "x-codex-image-route": "dot" },
      }),
      { connectionId: "test" },
    );
    assert.equal(response.status, status);
    const { error } = await response.json();
    assert.equal(error.code, code);
    assert.equal(error.message, message);
    assert.deepEqual(calls, ["Prewarm", "Attach", "AddUserMessage"]);
  });
}
