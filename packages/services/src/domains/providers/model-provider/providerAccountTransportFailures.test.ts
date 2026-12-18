import assert from "node:assert/strict";
import test from "node:test";
import { ToolSchemaCompatibilityError } from "@lcode/provider";
import { ProviderAccountTransport } from "./providerAccountTransport.js";

test("OAuth Host keeps the Unicode ticket scope outside HTTP headers", async (t) => {
  const sessionKey = JSON.stringify(["D:/fixture/测试🧪", "fixture-session"]);
  let calls = 0;
  const transport = new ProviderAccountTransport(async (ticket, request) => {
    calls++;
    assert.equal(ticket.sessionId, sessionKey);
    assert.equal(request.headers.get("x-lcode-session-id"), null);
    return new Response("ok");
  });
  t.after(() => transport.dispose());
  const auth = await transport.issue("fixture", "model", "openai-chat-completions", sessionKey);
  const response = await fetch(auth.baseURL + "/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer " + auth.apiKey, "x-lcode-session-id": "forged" },
    body: JSON.stringify({ model: "model" }),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
  assert.equal(calls, 1);
});

test("OAuth Host returns terminal input errors with zero dispatches", async (t) => {
  let calls = 0;
  const transport = new ProviderAccountTransport(async () => {
    calls++;
    return new Response("ok");
  });
  t.after(() => transport.dispose());
  const auth = await transport.issue("fixture", "model", "openai-chat-completions");
  const send = (
    body: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array<ArrayBuffer>>,
  ) => {
    const init = {
      method: "POST",
      headers: { authorization: "Bearer " + auth.apiKey },
      body,
      duplex: "half" as const,
    };
    return fetch(auth.baseURL + "/chat/completions", init);
  };
  const chunk = new Uint8Array(1024 * 1024);
  let remainingChunks = 34;
  const oversizedStream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (remainingChunks-- > 0) controller.enqueue(chunk);
      else controller.close();
    },
  });
  const cases = [
    { body: "{fixture-private-input", status: 400 },
    { body: "null", status: 400 },
    { body: '{"model":"fixture-private-model"}', status: 400 },
    { body: new Uint8Array(32 * 1024 * 1024 + 1), status: 413 },
    { body: oversizedStream, status: 413 },
  ];
  for (const { body, status } of cases) {
    const response = await send(body);
    assert.equal(response.status, status);
    const text = await response.text();
    assert.doesNotMatch(text, /fixture-private-/);
    const { error } = JSON.parse(text);
    assert.equal(error.code, "invalid_model_request");
    assert.equal(error.retryable, false);
    assert.equal(calls, 0);
  }
  const accepted = await send(JSON.stringify({ model: "model" }));
  assert.equal(await accepted.text(), "ok");
  assert.equal(calls, 1);
});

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

test(
  "OAuth Host suppresses error logs when client cancels during execute or response",
  { timeout: 10000 },
  async (t) => {
    const errorLogs: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => errorLogs.push(args));

    // Case 1: client aborts while waiting in execute phase (e.g. user clicks Stop)
    let executeAborted!: () => void;
    const executeAbortedPromise = new Promise<void>((resolve) => {
      executeAborted = resolve;
    });
    const transportExecute = new ProviderAccountTransport(async (_ticket, request) => {
      await new Promise<void>((_, reject) => {
        request.signal.addEventListener("abort", () => {
          executeAborted();
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
      return new Response("unreachable");
    });
    t.after(() => transportExecute.dispose());
    const auth1 = await transportExecute.issue("workbuddy-ai", "smart", "openai-chat-completions");
    const clientAbort1 = new AbortController();
    const req1 = fetch(auth1.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + auth1.apiKey },
      body: JSON.stringify({ model: "smart" }),
      signal: clientAbort1.signal,
    });
    setTimeout(() => clientAbort1.abort(), 30);
    await assert.rejects(req1);
    await executeAbortedPromise;
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(errorLogs.length, 0);

    // Case 2: client aborts after HTTP 200 SSE headers and first chunk (e.g. turn interrupted)
    let responseAborted!: () => void;
    const responseAbortedPromise = new Promise<void>((resolve) => {
      responseAborted = resolve;
    });
    const transportResponse = new ProviderAccountTransport(async (_ticket, request) => {
      request.signal.addEventListener("abort", () => responseAborted());
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    t.after(() => transportResponse.dispose());
    const auth2 = await transportResponse.issue("workbuddy", "smart", "openai-chat-completions");
    const clientAbort2 = new AbortController();
    const res2 = await fetch(auth2.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + auth2.apiKey },
      body: JSON.stringify({ model: "smart" }),
      signal: clientAbort2.signal,
    });
    assert.equal(res2.status, 200);
    const reader = res2.body!.getReader();
    await reader.read();
    clientAbort2.abort();
    await reader.cancel().catch(() => undefined);
    await responseAbortedPromise;
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(errorLogs.length, 0);
  },
);

test(
  "OAuth Host still logs error when upstream throws AbortError while client stays connected",
  { timeout: 10000 },
  async (t) => {
    const errorLogs: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => errorLogs.push(args));
    const transport = new ProviderAccountTransport(async () => {
      const err = new Error("upstream aborted");
      err.name = "AbortError";
      throw err;
    });
    t.after(() => transport.dispose());
    const auth = await transport.issue("workbuddy-ai", "smart", "openai-chat-completions");
    const res = await fetch(auth.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + auth.apiKey },
      body: JSON.stringify({ model: "smart" }),
    });
    assert.equal(res.status, 502);
    assert.equal(errorLogs.length, 1);
  },
);

test("OAuth Host logs validated modelId and routing metadata on 4xx driver error responses while dropping unsafe header values", async (t) => {
  const warnLogs: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => warnLogs.push(args));
  let call = 0;
  const transport = new ProviderAccountTransport(async () => {
    call += 1;
    if (call === 1) {
      return Response.json(
        { error: { code: 11133, message: "Invalid request parameters" } },
        {
          status: 400,
          headers: {
            "x-lcode-driver-error-code": "11133",
            "x-zcode-connection-id": "407baba9-c1e3-4449-9072-70cb41247fa2",
            "x-zcode-routing-strategy": "priority",
            "x-zcode-routing-reason": "selected",
          },
        },
      );
    }
    return Response.json(
      { error: { message: "Invalid request parameters" } },
      {
        status: 400,
        headers: {
          "x-zcode-connection-id": "Bearer fixture-secret-token with spaces",
          "x-zcode-routing-strategy": "invalid strategy!",
        },
      },
    );
  });
  t.after(() => transport.dispose());

  for (let i = 0; i < 2; i += 1) {
    const auth = await transport.issue(
      "workbuddy-ai",
      "deepseek-v4.1-flash",
      "openai-chat-completions",
    );
    const res = await fetch(auth.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + auth.apiKey },
      body: JSON.stringify({ model: "deepseek-v4.1-flash" }),
    });
    assert.equal(res.status, 400);
    await res.text();
  }

  assert.equal(warnLogs.length, 2);
  const firstSerialized = JSON.stringify(warnLogs[0]);
  assert.match(firstSerialized, /"modelId":"deepseek-v4\.1-flash"/);
  assert.match(firstSerialized, /"connectionId":"407baba9-c1e3-4449-9072-70cb41247fa2"/);
  assert.match(firstSerialized, /"routingStrategy":"priority"/);
  assert.match(firstSerialized, /"routingReason":"selected"/);
  assert.match(firstSerialized, /"driverErrorCode":"11133"/);

  const secondSerialized = JSON.stringify(warnLogs[1]);
  assert.match(secondSerialized, /"modelId":"deepseek-v4\.1-flash"/);
  assert.doesNotMatch(secondSerialized, /fixture-secret-token/);
  assert.doesNotMatch(secondSerialized, /"connectionId"/);
  assert.doesNotMatch(secondSerialized, /"routingStrategy"/);
});
