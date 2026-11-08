import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { createMcpCallRecoveryFetch } from "./call-recovery-fetch.js";
import { createTransport } from "./adapter-transport.js";

const endpoint = "https://mcp.example.invalid/rpc";
const body = JSON.stringify({
  jsonrpc: "2.0",
  id: 7,
  method: "tools/call",
  params: { name: "shell", arguments: { command: "private fixture" } },
});
const request = { method: "POST", body, headers: { authorization: "fixture-secret" } };
const tlsReset = () =>
  new TypeError("fetch failed", {
    cause: Object.assign(
      new Error("Client network socket disconnected before secure TLS connection was established"),
      { code: "ECONNRESET" },
    ),
  });

for (const [label, error] of [
  ["TLS", tlsReset()],
  ["DNS", Object.assign(new Error("dns"), { code: "EAI_AGAIN" })],
  ["refused", Object.assign(new Error("refused"), { code: "ECONNREFUSED" })],
  [
    "connect timeout",
    Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }),
  ],
] as const) {
  test(`tool POST retries one confirmed pre-connect failure: ${label}`, async () => {
    const calls: RequestInit[] = [];
    const logs: unknown[] = [];
    const response = new Response("fixture");
    const fetch = createMcpCallRecoveryFetch(
      (async (_input, init) => {
        calls.push(init!);
        if (calls.length === 1) throw error;
        return response;
      }) as typeof globalThis.fetch,
      { serverName: "fixture", logger: { warn: (...args: unknown[]) => logs.push(args) } as never },
    );
    const controller = new AbortController();
    assert.equal(await fetch(endpoint, { ...request, signal: controller.signal }), response);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.body, body);
      assert.equal(call.signal, controller.signal);
      assert.equal(call.headers, request.headers);
      assert.equal(call.redirect, "error");
    }
    assert.equal(logs.length, 1);
    assert.doesNotMatch(JSON.stringify(logs), /private fixture|fixture-secret|example\.invalid/);
  });
}

test("second failure is terminal and never becomes a third POST", async () => {
  let calls = 0;
  const error = tlsReset();
  const fetch = createMcpCallRecoveryFetch(
    (async () => {
      calls++;
      throw error;
    }) as typeof globalThis.fetch,
    { serverName: "fixture" },
  );
  await assert.rejects(fetch(endpoint, request), (e) => e === error);
  assert.equal(calls, 2);
});

test("real MCP HTTP transport wires recovery before SDK dispatch and delivers exactly one result", async () => {
  let calls = 0;
  const messages: unknown[] = [];
  const { transport } = await createTransport.call(
    {
      networkFetch: async (_input: unknown, init: RequestInit) => {
        calls++;
        assert.equal(init.redirect, "error");
        assert.equal(JSON.parse(init.body as string).id, 7);
        if (calls === 1) throw tlsReset();
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 7,
            result: { content: [{ type: "text", text: "done" }] },
          }),
          { headers: { "content-type": "application/json" } },
        );
      },
      createOfficialAuthFetch: () => undefined,
      createOAuthClientProvider: () => undefined,
    } as never,
    { type: "http", url: endpoint },
    "fixture",
    1,
  );
  transport.onmessage = (message) => messages.push(message);
  await transport.start();
  try {
    await transport.send(JSON.parse(body));
    assert.equal(calls, 2);
    assert.equal(messages.length, 1);
    assert.match(JSON.stringify(messages), /done/);
  } finally {
    await transport.close();
  }
});

for (const error of [
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("socket reset after write"), { code: "ECONNRESET" }),
  }),
  Object.assign(new Error("certificate"), { code: "CERT_HAS_EXPIRED" }),
  new Error("protocol failure"),
]) {
  test(`uncertain execution and permanent failures are not replayed: ${error.message}`, async () => {
    let calls = 0;
    const fetch = createMcpCallRecoveryFetch(
      (async () => {
        calls++;
        throw error;
      }) as typeof globalThis.fetch,
      { serverName: "fixture" },
    );
    await assert.rejects(fetch(endpoint, request), (e) => e === error);
    assert.equal(calls, 1);
  });
}

test("cancellation wins over a pre-connect failure and leaves no retry", async () => {
  const controller = new AbortController();
  let calls = 0;
  const fetch = createMcpCallRecoveryFetch(
    (async () => {
      calls++;
      controller.abort();
      throw tlsReset();
    }) as typeof globalThis.fetch,
    { serverName: "fixture" },
  );
  await assert.rejects(fetch(endpoint, { ...request, signal: controller.signal }));
  assert.equal(calls, 1);
});

test("GET, other RPC, malformed body and batch requests keep their existing transport semantics", async () => {
  for (const init of [
    { method: "GET" },
    { ...request, body: JSON.stringify({ method: "initialize" }) },
    { ...request, body: "{" },
    { ...request, body: JSON.stringify([{ method: "tools/call" }]) },
  ]) {
    let calls = 0;
    const fetch = createMcpCallRecoveryFetch(
      (async (_input, current) => {
        calls++;
        assert.equal(current, init);
        throw tlsReset();
      }) as typeof globalThis.fetch,
      { serverName: "fixture" },
    );
    await assert.rejects(fetch(endpoint, init));
    assert.equal(calls, 1);
  }
});

test("HTTP and in-band tool errors are returned once without body inspection", async () => {
  for (const status of [200, 400, 429, 500]) {
    let calls = 0;
    const response = new Response(JSON.stringify({ isError: true }), { status });
    const fetch = createMcpCallRecoveryFetch(
      (async () => {
        calls++;
        return response;
      }) as typeof globalThis.fetch,
      { serverName: "fixture" },
    );
    assert.equal(await fetch(endpoint, request), response);
    assert.equal(response.bodyUsed, false);
    assert.equal(calls, 1);
  }
});

test("native HTTP redirect never dispatches the command to a second endpoint", async () => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url!);
    res.writeHead(307, { location: "/replayed" }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const fetch = createMcpCallRecoveryFetch(globalThis.fetch, { serverName: "fixture" });
    await assert.rejects(fetch(`http://127.0.0.1:${address.port}/rpc`, request));
    assert.deepEqual(paths, ["/rpc"]);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("response-body disconnection and mixed aggregate errors are never replayed", async () => {
  let calls = 0;
  const fetch = createMcpCallRecoveryFetch(
    (async () => {
      calls++;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(tlsReset());
          },
        }),
      );
    }) as typeof globalThis.fetch,
    { serverName: "fixture" },
  );
  await assert.rejects((await fetch(endpoint, request)).text());
  assert.equal(calls, 1);
  const aggregate = createMcpCallRecoveryFetch(
    (async () => {
      calls++;
      throw new AggregateError([tlsReset(), new Error("response already received")]);
    }) as typeof globalThis.fetch,
    { serverName: "fixture" },
  );
  await assert.rejects(aggregate(endpoint, request));
  assert.equal(calls, 2);
});
