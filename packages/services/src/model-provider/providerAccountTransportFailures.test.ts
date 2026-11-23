import assert from "node:assert/strict";
import test from "node:test";
import { ToolSchemaCompatibilityError } from "@lcode/provider";
import { ProviderAccountTransport } from "./providerAccountTransport.js";

for (const kind of ["schema", "unknown", "spoof"] as const) {
  test(`OAuth Host preserves ${kind} error facts without exposing exception text`, async (t) => {
    const logs: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
    const secret = "fixture-private-token-and-path";
    const source =
      kind === "schema"
        ? new ToolSchemaCompatibilityError(secret)
        : Object.assign(
            new TypeError(secret),
            kind === "spoof" ? { name: "ToolSchemaCompatibilityError" } : {},
          );
    // Worker 的真实跨线程边界会保留固定字段，但不会保留 Error 子类 prototype。
    const wire = Object.assign(new Error(source.message), source, { name: source.name });
    const transport = new ProviderAccountTransport(async () => {
      throw wire;
    });
    t.after(() => transport.dispose());
    const auth = await transport.issue("aws-quick", "smart", "openai-chat-completions");
    const response = await fetch(auth.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + auth.apiKey, "content-type": "application/json" },
      body: JSON.stringify({ model: "smart", messages: [] }),
    });
    assert.equal(response.status, kind === "schema" ? 400 : 502);
    const body = await response.text();
    assert.doesNotMatch(body, new RegExp(secret));
    if (kind === "schema") {
      assert.equal(JSON.parse(body).error.code, "invalid_model_request");
      assert.equal(JSON.parse(body).error.retryable, false);
    } else {
      assert.equal(JSON.parse(body).error.code, "oauth_model_transport_exception");
      assert.equal(JSON.parse(body).error.diagnostic.phase, "execute");
      assert.equal(logs.length, 1);
      assert.doesNotMatch(JSON.stringify(logs), new RegExp(secret));
      assert.doesNotMatch(JSON.stringify(logs), new RegExp(auth.apiKey));
    }
  });
}

test(
  "OAuth Host records a safe response phase when a started stream fails",
  { timeout: 10000 },
  async (t) => {
    const logs: unknown[][] = [];
    let observed!: () => void;
    const recorded = new Promise<void>((resolve) => {
      observed = resolve;
    });
    t.mock.method(console, "error", (...args: unknown[]) => {
      logs.push(args);
      observed();
    });
    const transport = new ProviderAccountTransport(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
              setTimeout(() => controller.error(new TypeError("fixture-stream-secret")), 30);
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    t.after(() => transport.dispose());
    const auth = await transport.issue("aws-quick", "smart", "openai-chat-completions");
    const response = await fetch(auth.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + auth.apiKey },
      body: JSON.stringify({ model: "smart" }),
    });
    await assert.rejects(response.text());
    await recorded;
    assert.equal(logs.length, 1);
    assert.match(JSON.stringify(logs), /response/);
    assert.doesNotMatch(JSON.stringify(logs), /fixture-stream-secret/);
  },
);
