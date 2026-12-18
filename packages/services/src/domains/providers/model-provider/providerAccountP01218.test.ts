import assert from "node:assert/strict";
import test from "node:test";
import type { AuthDriver, AuthModel } from "@lcode/provider-node";
import { PROVIDER_ROUTING_FAILOVER_HEADER } from "@lcode/shared";
import { executeProviderAccountPool } from "./providerAccountPool.js";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";

interface TestAccount {
  connectionId: string;
  channelId: string;
  enabled: boolean;
  generation: number;
  models: readonly AuthModel[];
}

function makeAccount(connectionId: string, channelId: string, models: string[]): TestAccount {
  return {
    connectionId,
    channelId,
    enabled: true,
    generation: 1,
    models: models.map((id) => ({
      id,
      name: id,
      protocol: "openai-chat-completions",
      baseURL: `https://${connectionId}.invalid/v1`,
      routingPortability: "portable",
    })),
  };
}

function createFixture(
  channelId: string,
  accounts: TestAccount[],
  respond: (accountId: string, modelId: string) => Response,
  nowRef: { value: number },
) {
  const scheduler = new ProviderAccountScheduler(
    async () => ({ version: 1, strategy: "primary-backup" }),
    { peek: () => undefined },
    { now: () => nowRef.value },
  );
  const calls: Array<{ accountId: string; modelId: string }> = [];
  const host = {
    read: async () => accounts,
    driver: async (account: TestAccount): Promise<AuthDriver> =>
      ({
        routingSingleAttempt: true,
        fetch: async (input: Request | string | URL) => {
          const req = input instanceof Request ? input : new Request(input);
          const body = JSON.parse(await req.text()) as { model: string };
          calls.push({ accountId: account.connectionId, modelId: body.model });
          return respond(account.connectionId, body.model);
        },
      }) as unknown as AuthDriver,
    context: () => ({}) as never,
    track: () => new AbortController(),
    untrack: () => {},
    preferred: new Map<string, string>(),
    withAccountLock: async <R>(_account: TestAccount, op: () => Promise<R>) => op(),
  };
  let seq = 0;
  const invoke = (modelId: string) =>
    executeProviderAccountPool(
      host,
      {
        channelId,
        modelId,
        protocol: "openai-chat-completions",
        sessionId: "session-p0",
        routingInvocation: {
          capability: "single-attempt-routing-v1",
          workspaceKey: "ws-p0",
          sessionId: "session-p0",
          turnId: "turn-p0",
          attemptId: `attempt-${++seq}`,
        },
      },
      new Request("https://local.invalid/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: modelId }),
      }),
      { routing: scheduler },
    );
  return { scheduler, calls, invoke };
}

test("P02 Claude safeguards refusal does not cool account or fail over and strips internal marker", async () => {
  const now = { value: 1_000_000 };
  const f = createFixture(
    "claude",
    [
      makeAccount("acc-a", "claude", ["claude-sonnet"]),
      makeAccount("acc-b", "claude", ["claude-sonnet"]),
    ],
    () =>
      Response.json(
        { error: { type: "invalid_request_error", message: "blocked by safeguards" } },
        { status: 400, headers: { "x-lcode-content-refusal": "safeguards" } },
      ),
    now,
  );
  try {
    const first = await f.invoke("claude-sonnet");
    assert.equal(first.status, 400);
    assert.equal(first.headers.get("x-lcode-content-refusal"), null);
    assert.equal(first.headers.get(PROVIDER_ROUTING_FAILOVER_HEADER), null);
    await first.text();

    // 同一账号不应进入冷却或切到备用账号。
    const second = await f.invoke("claude-sonnet");
    assert.equal(second.headers.get("x-zcode-connection-id"), "acc-a");
    await second.text();
    assert.deepEqual(
      f.calls.map((c) => c.accountId),
      ["acc-a", "acc-a"],
    );
  } finally {
    f.scheduler.dispose();
  }
});

test("P03 normalized 429 concurrency limit cools account briefly instead of permanent block and fails over", async () => {
  const now = { value: 2_000_000 };
  const f = createFixture(
    "kimi",
    [makeAccount("acc-a", "kimi", ["k2"]), makeAccount("acc-b", "kimi", ["k2"])],
    (accountId) =>
      accountId === "acc-a"
        ? Response.json(
            { error: { message: "reached concurrency limit" } },
            {
              status: 429,
              headers: {
                "x-lcode-concurrency-limit": "true",
                "x-lcode-rate-limit-scope": "key",
                "retry-after": "5",
              },
            },
          )
        : Response.json({ ok: true }, { status: 200 }),
    now,
  );
  try {
    const first = await f.invoke("k2");
    assert.equal(first.status, 429);
    assert.equal(first.headers.get("x-lcode-concurrency-limit"), null);
    assert.equal(first.headers.get(PROVIDER_ROUTING_FAILOVER_HEADER), "account");
    await first.text();

    const second = await f.invoke("k2");
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-zcode-connection-id"), "acc-b");
    await second.text();

    // 5 秒短暂冷却过期后，acc-a 重新可用，证明未被标为永久不可用。
    now.value += 6_000;
    const third = await f.invoke("k2");
    assert.equal(third.status, 429);
    assert.equal(third.headers.get("x-zcode-connection-id"), "acc-a");
    await third.text();
  } finally {
    f.scheduler.dispose();
  }
});

test("P06 Cursor Free-plan 403 marker blocks only that model on acc-a, fails over to acc-b, and keeps other models usable", async () => {
  const now = { value: 3_000_000 };
  const f = createFixture(
    "cursor",
    [
      makeAccount("acc-a", "cursor", ["opus", "auto"]),
      makeAccount("acc-b", "cursor", ["opus", "auto"]),
    ],
    (accountId, modelId) => {
      if (accountId === "acc-a" && modelId === "opus") {
        return Response.json(
          { error: { message: "model unavailable on free" } },
          { status: 403, headers: { "x-lcode-cursor-model-refusal": "true" } },
        );
      }
      return Response.json({ ok: true, accountId, modelId }, { status: 200 });
    },
    now,
  );
  try {
    const first = await f.invoke("opus");
    assert.equal(first.status, 403);
    assert.equal(first.headers.get("x-lcode-cursor-model-refusal"), null);
    assert.equal(first.headers.get(PROVIDER_ROUTING_FAILOVER_HEADER), "account");
    await first.text();

    // 同模型切到 acc-b（付费账号）成功。
    const failover = await f.invoke("opus");
    assert.equal(failover.status, 200);
    assert.equal(failover.headers.get("x-zcode-connection-id"), "acc-b");
    await failover.text();

    // acc-a 上的另一个模型 auto 仍可正常服务，未被整号封锁。
    const otherModel = await f.invoke("auto");
    assert.equal(otherModel.status, 200);
    assert.equal(otherModel.headers.get("x-zcode-connection-id"), "acc-a");
    await otherModel.text();
  } finally {
    f.scheduler.dispose();
  }
});
