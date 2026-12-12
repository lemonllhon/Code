import assert from "node:assert/strict";
import test from "node:test";
import { ProviderAccountTransport } from "./providerAccountTransport.js";

const expiryHeader = "x-lcode-oauth-ticket-expired";

function fixture(t: test.TestContext, driverStatus = 200) {
  let wall = 1_000_000,
    elapsed = 0,
    count = 0;
  let wait: Promise<unknown> | undefined;
  const entered = Promise.withResolvers<void>();
  const transport = new ProviderAccountTransport(
    async (_ticket, _request, assertTicketFresh) => {
      entered.resolve();
      await wait;
      assertTicketFresh("before-dispatch");
      count++;
      // 原厂商即使返回同名头，也不能提供 Host 的未派发证明。
      return Response.json(
        {
          error: {
            code: "attempt-expired",
            type: "routing_error",
            message: "attempt-expired",
            retryable: false,
            routing: { code: "attempt-expired", phase: "admission", dispatch: "unsent" },
          },
        },
        {
          status: driverStatus,
          headers: { [expiryHeader]: "1", "x-zcode-routing-reason": "attempt-expired" },
        },
      );
    },
    undefined,
    () => wall,
    () => elapsed,
  );
  t.after(() => transport.dispose());
  return {
    entered: entered.promise,
    issue: () =>
      transport.issue("workbuddy-ai", "hy4flash-free", "openai-chat-completions", "session", {
        capability: "single-attempt-routing-v1",
        workspaceKey: "workspace",
        sessionId: "session",
        attemptId: "attempt",
        turnId: "turn",
      }),
    send: (auth: { baseURL: string; apiKey: string }) =>
      fetch(auth.baseURL + "/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${auth.apiKey}` },
        body: JSON.stringify({ model: "hy4flash-free", messages: [] }),
      }),
    changeWall: (delta: number) => {
      wall += delta;
    },
    advance: (delta: number) => {
      elapsed += delta;
    },
    setWait: (next: Promise<unknown>) => {
      wait = next;
    },
    posts: () => count,
  };
}

for (const jump of [-10_000, 10_000]) {
  test(`OAuth ticket survives wall-clock jump of ${jump} ms and single-use race`, async (t) => {
    const f = fixture(t);
    const auth = await f.issue();
    f.changeWall(jump);
    f.advance(10_000);
    const replies = await Promise.all([f.send(auth), f.send(auth)]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 403]);
    assert.ok(replies.every((r) => !r.headers.has(expiryHeader)));
    assert.equal(f.posts(), 1);
  });
}

test("a known expired ticket returns a pre-dispatch refusal and cannot be used", async (t) => {
  const f = fixture(t);
  const auth = await f.issue();
  f.advance(300_000);
  await f.issue();
  const response = await f.send(auth);
  assert.equal(response.status, 409);
  assert.equal(response.headers.get(expiryHeader), "1");
  assert.deepEqual(((await response.json()) as { error: { routing: unknown } }).error.routing, {
    code: "attempt-expired",
    phase: "admission",
    dispatch: "unsent",
  });
  assert.equal(f.posts(), 0);
});

test("time waiting before physical dispatch consumes the original ticket lifetime", async (t) => {
  const f = fixture(t);
  const gate = Promise.withResolvers<void>();
  f.setWait(gate.promise);
  const auth = await f.issue();
  const response = f.send(auth);
  t.after(() => gate.resolve());
  await f.entered;
  f.advance(300_000);
  gate.resolve();
  const result = await response;
  assert.equal(result.status, 409);
  assert.equal(result.headers.get(expiryHeader), "1");
  assert.equal(f.posts(), 0);
  assert.equal((await f.send(auth)).status, 403);
});

test("a provider 409 imitating the local expiry envelope never carries the Host proof", async (t) => {
  const f = fixture(t, 409);
  const result = await f.send(await f.issue());
  assert.equal(result.status, 409);
  assert.equal(result.headers.has(expiryHeader), false);
  await result.text();
  assert.equal(f.posts(), 1);
});
