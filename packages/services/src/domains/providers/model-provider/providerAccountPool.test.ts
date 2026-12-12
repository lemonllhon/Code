import assert from "node:assert/strict";
import test from "node:test";
import type { AuthDriver, AuthDriverContext, AuthWireProtocol } from "@lcode/provider-node";
import { executeProviderAccountPool } from "./providerAccountPool.js";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";

const protocol = "openai-chat-completions" as const;
function fixture(
  run: (id: string, request: Request, context: AuthDriverContext) => Promise<Response>,
  channelId = "fixture",
  routing?: ProviderAccountScheduler,
) {
  const accounts = ["first", "second", "disabled", "other-protocol"].map((id) => ({
    connectionId: id,
    generation: 1,
    channelId,
    enabled: id !== "disabled",
    models: [
      {
        id: "model",
        name: "Model",
        baseURL: "https://fixture.invalid/v1",
        protocol: (id === "other-protocol" ? "anthropic-messages" : protocol) as AuthWireProtocol,
      },
    ],
  }));
  const active = new Set<AbortController>();
  const calls: string[] = [];
  const host = {
    read: async () => accounts,
    driver: async (account: (typeof accounts)[number]): Promise<AuthDriver> => ({
      routingSingleAttempt: true,
      methods: async () => [],
      authorize: async () => {
        throw new Error("not used");
      },
      models: async () => account.models,
      fetch: async (request, context) => {
        calls.push(account.connectionId);
        assert.equal(request.headers.get("x-lcode-session-id"), null);
        return run(account.connectionId, request, context);
      },
    }),
    context: () => ({ read: async () => null, write: async () => {} }),
    track: () => {
      const controller = new AbortController();
      active.add(controller);
      return controller;
    },
    untrack: (_id: string, controller: AbortController) => {
      active.delete(controller);
    },
    preferred: new Map<string, string>(),
    withAccountLock: async <T>(_account: (typeof accounts)[number], operation: () => Promise<T>) =>
      operation(),
  };
  function request(session = "session", signal?: AbortSignal, modelId = "model") {
    return executeProviderAccountPool(
      host,
      {
        channelId,
        modelId,
        protocol,
        sessionId: session,
        routingInvocation: routing
          ? {
              capability: "single-attempt-routing-v1",
              workspaceKey: "workspace",
              sessionId: session,
              attemptId: session,
              turnId: session,
            }
          : undefined,
      },
      new Request("http://localhost/v1/chat/completions", {
        method: "POST",
        headers: { "x-lcode-session-id": "forged" },
        body: JSON.stringify({ model: modelId }),
        signal,
      }),
      { routing },
    );
  }
  return { accounts, active, calls, request };
}

test("OAuth parent completes while two child streams on the same connection remain active", async (t) => {
  const routing = new ProviderAccountScheduler(async () => null, { peek: () => undefined });
  const streams: Response[] = [];
  t.after(async () => {
    await Promise.all(streams.map((response) => response.body?.cancel()));
    routing.dispose();
  });
  let dispatched = 0;
  const pool = fixture(
    async () => {
      dispatched++;
      return dispatched === 3
        ? new Response("parent response")
        : new Response(new ReadableStream());
    },
    "fixture",
    routing,
  );
  pool.accounts.splice(1);
  streams.push(await pool.request("child-one"), await pool.request("child-two"));
  assert.equal(routing.readDiagnostics("fixture")!.owner.reservations, 2);
  const parent = await pool.request("parent-response");
  assert.deepEqual(pool.calls, ["first", "first", "first"]);
  assert.equal(routing.readDiagnostics("fixture")!.owner.reservations, 3);
  assert.equal(await parent.text(), "parent response");
  assert.equal(routing.readDiagnostics("fixture")!.owner.reservations, 2);
  await streams[0]!.body!.cancel();
  await streams[1]!.body!.cancel();
  assert.equal(routing.readDiagnostics("fixture")!.owner.reservations, 0);
});

for (const channel of ["codex", "claude", "copilot", "fixture"])
  test(`Host ${channel} content refusal cannot switch accounts`, async () => {
    const pool = fixture(
      async () =>
        Response.json(
          { error: { code: "cyber_policy", message: "fixture refusal" } },
          { status: 403 },
        ),
      channel,
    );
    const res = await pool.request();
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("x-lcode-upstream-status"), "403");
    await res.text();
    assert.deepEqual(pool.calls, ["first"]);
    assert.equal(pool.active.size, 0);
  });

test("Copilot model refusal tries another account for the exact model and hides the internal marker", async () => {
  const pool = fixture(async (id, request) => {
    assert.equal(((await request.json()) as { model: string }).model, "model");
    return id === "first"
      ? Response.json(
          { error: { code: "model_not_supported" } },
          { status: 400, headers: { "x-zcode-model-refused": "true" } },
        )
      : new Response("second");
  }, "copilot");
  const response = await pool.request();
  assert.equal(await response.text(), "second");
  assert.deepEqual(pool.calls, ["first", "second"]);
  assert.equal(response.headers.get("x-zcode-model-refused"), null);
  assert.equal(pool.active.size, 0);
});

test("ordinary 400 is never retried and an exhausted Copilot refusal preserves its diagnostic", async () => {
  for (const refused of [false, true]) {
    const pool = fixture(
      async () =>
        new Response("account cannot call exact model", {
          status: 400,
          headers: refused ? { "x-zcode-model-refused": "true" } : {},
        }),
      "copilot",
    );
    const response = await pool.request();
    assert.equal(response.status, 400);
    assert.equal(await response.text(), "account cannot call exact model");
    assert.equal(pool.calls.length, refused ? 2 : 1);
    assert.equal(pool.active.size, 0);
  }
});

test("account preferences stay within each session and skip disabled or incompatible accounts", async () => {
  let limited = true;
  const a = JSON.stringify(["D:/fixture/甲🧪", "same-session"]);
  const b = JSON.stringify(["D:/fixture/乙", "same-session"]);
  const scopes: Array<string | undefined> = [];
  const pool = fixture(async (id, _request, context) => {
    scopes.push(context.requestSessionKey);
    return new Response(id, { status: id === "first" && limited ? 429 : 200 });
  });
  assert.equal(await (await pool.request(a)).text(), "second");
  limited = false;
  assert.equal(await (await pool.request(b)).text(), "first");
  assert.equal(await (await pool.request(a)).text(), "second");
  pool.accounts[1]!.models = [];
  assert.equal(await (await pool.request(a)).text(), "first");
  assert.deepEqual(pool.calls, ["first", "second", "first", "second", "first"]);
  assert.deepEqual(scopes, [a, a, b, a, a]);
  assert.equal(pool.active.size, 0);
});

test("manually added model IDs use an authorized fixed endpoint without widening known model account access", async () => {
  const pool = fixture(async (id, request, context) => {
    assert.equal(context.requestModel, undefined);
    assert.equal(request.url, "https://fixture.invalid/v1/chat/completions");
    const body = (await request.json()) as { model: string };
    assert.equal(body.model, "new-model");
    return new Response(id);
  });
  assert.equal(await (await pool.request("custom", undefined, "new-model")).text(), "first");
  assert.deepEqual(pool.calls, ["first"]);
});

test("exhausted accounts preserve the last upstream failure and actual account attribution", async () => {
  const pool = fixture(async (id) => new Response(id, { status: id === "first" ? 429 : 503 }));
  const response = await pool.request();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("x-zcode-connection-id"), "second");
  assert.equal(await response.text(), "second");
  assert.deepEqual(pool.calls, ["first", "second"]);
  assert.equal(pool.active.size, 0);
});

test("a stream failure after output never switches accounts or joins another answer", async () => {
  let output!: ReadableStreamDefaultController<Uint8Array>;
  const pool = fixture(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            output = controller;
            controller.enqueue(new TextEncoder().encode("first chunk"));
          },
        }),
      ),
  );
  const response = await pool.request();
  const reader = response.body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "first chunk");
  output.error(new Error("upstream disconnected"));
  await assert.rejects(reader.read(), /upstream disconnected/u);
  assert.deepEqual(pool.calls, ["first"]);
  assert.equal(pool.active.size, 0);
});

test("cancelling the request aborts the active account without starting a fallback", async () => {
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pool = fixture(
    async (_id, request) =>
      new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), {
          once: true,
        });
        entered();
      }),
  );
  const controller = new AbortController();
  const response = pool.request("session", controller.signal);
  await ready;
  controller.abort();
  await assert.rejects(response, { name: "AbortError" });
  assert.deepEqual(pool.calls, ["first"]);
  assert.equal(pool.active.size, 0);
});

test(
  "a cancelled pending read keeps tracking until the underlying cancellation completes",
  { timeout: 1500 },
  async () => {
    let cancel!: () => void, ended!: () => void;
    const cancellation = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    const physicalEnd = new Promise<void>((resolve) => {
      ended = resolve;
    });
    const pool = fixture(
      async () =>
        new Response(
          new ReadableStream({
            start(output) {
              output.enqueue(new Uint8Array([1]));
            },
            cancel: () => cancellation,
          }),
        ),
    );
    const remove = pool.active.delete.bind(pool.active);
    pool.active.delete = (value) => {
      const result = remove(value);
      ended();
      return result;
    };
    const controller = new AbortController();
    const response = await pool.request("physical", controller.signal);
    const reader = response.body!.getReader();
    await reader.read();
    const pending = reader.read();
    controller.abort();
    await pending;
    assert.equal(pool.active.size, 1);
    assert.deepEqual(pool.calls, ["first"]);
    cancel();
    await physicalEnd;
    assert.equal(pool.active.size, 0);
  },
);

test("provider account pool isolates auxiliary lanes and subagent actors while forwarding detached continuation flag", async () => {
  const seen: Array<{
    requestSessionKey?: string;
    allowDetachedToolContinuation?: boolean;
  }> = [];
  const host = {
    read: async () => [
      {
        connectionId: "first",
        generation: 1,
        channelId: "antigravity-cli",
        enabled: true,
        models: [
          {
            id: "gemini-4-neon",
            name: "Gemini",
            baseURL: "https://fixture.invalid/v1",
            protocol: "anthropic-messages" as const,
          },
        ],
      },
    ],
    driver: async (): Promise<AuthDriver> => ({
      routingSingleAttempt: true,
      methods: async () => [],
      authorize: async () => {
        throw new Error("not used");
      },
      models: async () => [],
      fetch: async (_request, context) => {
        seen.push({
          requestSessionKey: context.requestSessionKey,
          allowDetachedToolContinuation: context.allowDetachedToolContinuation,
        });
        return new Response("ok");
      },
    }),
    context: () => ({ read: async () => null, write: async () => {} }),
    track: () => new AbortController(),
    untrack: () => {},
    preferred: new Map<string, string>(),
    withAccountLock: async <T>(_account: unknown, operation: () => Promise<T>) => operation(),
  };

  const invoke = (
    overrides: Partial<
      NonNullable<Parameters<typeof executeProviderAccountPool>[1]["routingInvocation"]>
    >,
  ) =>
    executeProviderAccountPool(
      host,
      {
        channelId: "antigravity-cli",
        modelId: "gemini-4-neon",
        protocol: "anthropic-messages",
        routingInvocation: {
          capability: "single-attempt-routing-v1",
          workspaceKey: "ws-1",
          remoteSessionId: "rem-1",
          sessionId: "sess-root",
          attemptId: "att-1",
          actorId: "sess-root",
          ...overrides,
        },
      },
      new Request("http://localhost/v1/messages", {
        method: "POST",
        body: JSON.stringify({ model: "gemini-4-neon" }),
      }),
    );

  // 1. 根会话主对话保持原三元组不变。
  await (await invoke({})).text();
  // 2. compact 辅助通道独立隔离，绝不与主对话共享 requestSessionKey。
  await (await invoke({ sessionScopeLane: "compact" })).text();
  // 3. 子代理（actorId !== sessionId）独立隔离。
  await (await invoke({ actorId: "sess-child-1" })).text();
  // 4. 子代理内部 compact 同时包含 actor 与 lane 两层隔离。
  await (await invoke({ actorId: "sess-child-1", sessionScopeLane: "compact" })).text();
  // 5. 压缩后主对话保留尾部透传 allowDetachedToolContinuation。
  await (await invoke({ allowDetachedToolContinuation: true })).text();

  assert.deepEqual(seen, [
    {
      requestSessionKey: JSON.stringify(["ws-1", "rem-1", "sess-root"]),
      allowDetachedToolContinuation: undefined,
    },
    {
      requestSessionKey: JSON.stringify(["ws-1", "rem-1", "sess-root", "lane", "compact"]),
      allowDetachedToolContinuation: undefined,
    },
    {
      requestSessionKey: JSON.stringify(["ws-1", "rem-1", "sess-root", "actor", "sess-child-1"]),
      allowDetachedToolContinuation: undefined,
    },
    {
      requestSessionKey: JSON.stringify([
        "ws-1",
        "rem-1",
        "sess-root",
        "actor",
        "sess-child-1",
        "lane",
        "compact",
      ]),
      allowDetachedToolContinuation: undefined,
    },
    {
      requestSessionKey: JSON.stringify(["ws-1", "rem-1", "sess-root"]),
      allowDetachedToolContinuation: true,
    },
  ]);
});

test("driver receives the selected account's persisted model on every route", async () => {
  const limits: Array<number | undefined> = [];
  const pool = fixture(async (id, _request, context) => {
    limits.push(context.requestModel?.maxContextWindow);
    return new Response(id, { status: id === "first" ? 429 : 200 });
  });
  Object.assign(pool.accounts[0]!.models[0]!, { maxContextWindow: 128000 });
  Object.assign(pool.accounts[1]!.models[0]!, { maxContextWindow: 400000 });
  assert.equal(await (await pool.request()).text(), "second");
  assert.deepEqual(limits, [128000, 400000]);
});
