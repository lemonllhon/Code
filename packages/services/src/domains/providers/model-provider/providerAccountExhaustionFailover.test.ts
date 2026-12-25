import assert from "node:assert/strict";
import test from "node:test";
import type { AuthDriver, AuthModel } from "@lcode/provider-node";
import { PROVIDER_ROUTING_FAILOVER_HEADER } from "@lcode/shared";
import { executeProviderAccountPool } from "./providerAccountPool.js";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";
import { projectOAuthRoutingDiagnostics } from "./providerAccountRoutingDiagnostics.js";

interface TestAccount {
  connectionId: string;
  channelId: string;
  enabled: boolean;
  generation: number;
  routingEpoch?: number;
  models: readonly AuthModel[];
}

function makeAccount(
  connectionId: string,
  channelId: string,
  portability: AuthModel["routingPortability"] = "portable",
): TestAccount {
  return {
    connectionId,
    channelId,
    enabled: true,
    generation: 1,
    models: [
      {
        id: "fixture-model",
        name: "Fixture Model",
        protocol: "openai-chat-completions",
        baseURL: `https://${connectionId}.invalid/v1`,
        routingPortability: portability,
      },
    ],
  };
}

function createPoolFixture(
  channelId: string,
  accounts: TestAccount[],
  respond: (accountId: string, callIndex: number) => Promise<Response> | Response,
  nowRef: { value: number },
  strategy: "reliable-first" | "primary-backup" = "primary-backup",
) {
  const scheduler = new ProviderAccountScheduler(
    async () => ({ version: 1, strategy }),
    { peek: () => undefined },
    { now: () => nowRef.value },
  );
  const calls: string[] = [];
  const host = {
    read: async () => accounts,
    driver: async (account: TestAccount): Promise<AuthDriver> =>
      ({
        routingSingleAttempt: true,
        fetch: async () => {
          calls.push(account.connectionId);
          return respond(account.connectionId, calls.length);
        },
      }) as unknown as AuthDriver,
    context: () => ({}) as never,
    track: () => new AbortController(),
    untrack: () => {},
    preferred: new Map<string, string>(),
    withAccountLock: async <R>(_account: TestAccount, op: () => Promise<R>) => op(),
  };
  let attemptSeq = 0;
  const invoke = (sessionId = "session-1") =>
    executeProviderAccountPool(
      host,
      {
        channelId,
        modelId: "fixture-model",
        protocol: "openai-chat-completions",
        sessionId,
        routingInvocation: {
          capability: "single-attempt-routing-v1",
          workspaceKey: "ws-1",
          sessionId,
          turnId: "turn-1",
          attemptId: `attempt-${++attemptSeq}`,
        },
      },
      new Request("https://local.invalid/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "fixture-model" }),
      }),
      { routing: scheduler },
    );
  return { scheduler, calls, invoke };
}

for (const status of [401, 402, 403]) {
  for (const scope of ["provider", "request"]) {
    test(`OAuth ${status} with explicit ${scope} scope never rotates or disables one account`, async (t) => {
      const now = { value: 1_000_000 };
      const channel = "codex";
      const f = createPoolFixture(
        channel,
        [makeAccount("a", channel), makeAccount("b", channel)],
        (_, index) =>
          index === 1
            ? Response.json(
                { error: { code: "quota" } },
                { status, headers: { "x-lcode-rate-limit-scope": scope } },
              )
            : new Response("ok"),
        now,
      );
      t.after(() => f.scheduler.dispose());
      const failed = await f.invoke();
      await failed.text();
      assert.equal(failed.headers.get("x-lcode-rate-limit-scope"), scope);
      assert.equal(failed.headers.has(PROVIDER_ROUTING_FAILOVER_HEADER), false);
      assert.equal(f.scheduler.readDiagnostics(channel)?.blockedCount, 0);
      if (scope === "request") {
        await (await f.invoke("other")).text();
        assert.deepEqual(f.calls, ["a", "a"]);
      }
    });
  }
}

test("non-Codex OAuth 402 cools only the spent account, emits failover header, and switches to backup account", async () => {
  const now = { value: 1_000_000 };
  const accounts = [makeAccount("acc-a", "minimax"), makeAccount("acc-b", "minimax")];
  const f = createPoolFixture(
    "minimax",
    accounts,
    (id) =>
      id === "acc-a"
        ? Response.json(
            { error: { code: "credit_balance_exhausted", message: "Insufficient credits" } },
            { status: 402 },
          )
        : Response.json({ ok: true }, { status: 200 }),
    now,
  );
  try {
    const first = await f.invoke();
    assert.equal(first.status, 402);
    assert.equal(first.headers.get("x-zcode-connection-id"), "acc-a");
    assert.equal(first.headers.get("x-lcode-rate-limit-scope"), "key");
    assert.equal(first.headers.get(PROVIDER_ROUTING_FAILOVER_HEADER), "account");
    await first.text();

    const second = await f.invoke();
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-zcode-connection-id"), "acc-b");
    assert.equal(second.headers.has(PROVIDER_ROUTING_FAILOVER_HEADER), false);
    await second.text();
    assert.deepEqual(f.calls, ["acc-a", "acc-b"]);
  } finally {
    f.scheduler.dispose();
  }
});

test("Google personal quota 429 (even without explicit scope) cools only Account A, emits failover header, and switches to Account B", async () => {
  const now = { value: 1_000_000 };
  const accounts = [makeAccount("google-a", "google"), makeAccount("google-b", "google")];
  const f = createPoolFixture(
    "google",
    accounts,
    async (id) => {
      if (id === "google-a") {
        return Response.json(
          {
            error: {
              code: "exceeded_current_quota_error",
              type: "exceeded_current_quota_error",
              message: "Individual quota reached. Resets in 2h",
            },
          },
          { status: 429 },
        );
      }
      return Response.json({ ok: true }, { status: 200 });
    },
    now,
  );
  try {
    const first = await f.invoke();
    assert.equal(first.status, 429);
    assert.equal(first.headers.get("x-lcode-rate-limit-scope"), "key");
    assert.equal(first.headers.get(PROVIDER_ROUTING_FAILOVER_HEADER), "account");
    await first.text();

    const second = await f.invoke();
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-zcode-connection-id"), "google-b");
    await second.text();
  } finally {
    f.scheduler.dispose();
  }
});

test("OAuth 401/403 and Copilot modelRefused block only the affected account/model and fail over; WorkBuddy request rejection does not", async () => {
  const now = { value: 1_000_000 };
  // 1) 401 auth failure -> fails over to Account B
  const authFix = createPoolFixture(
    "kiro",
    [makeAccount("k-a", "kiro"), makeAccount("k-b", "kiro")],
    (id) =>
      id === "k-a"
        ? Response.json({ error: { message: "Unauthorized" } }, { status: 401 })
        : Response.json({ ok: true }),
    now,
  );
  try {
    const r1 = await authFix.invoke();
    assert.equal(r1.status, 401);
    assert.equal(r1.headers.get(PROVIDER_ROUTING_FAILOVER_HEADER), "account");
    await r1.text();
    const r2 = await authFix.invoke();
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get("x-zcode-connection-id"), "k-b");
    await r2.text();
  } finally {
    authFix.scheduler.dispose();
  }

  // 2) Copilot modelRefused (400 + x-zcode-model-refused) -> blocks [account, protocol, model] and fails over
  const copilotFix = createPoolFixture(
    "copilot",
    [makeAccount("cp-a", "copilot"), makeAccount("cp-b", "copilot")],
    (id) =>
      id === "cp-a"
        ? Response.json(
            { error: { code: "model_not_supported", message: "Model refused" } },
            { status: 400, headers: { "x-zcode-model-refused": "true" } },
          )
        : Response.json({ ok: true }),
    now,
  );
  try {
    const r1 = await copilotFix.invoke();
    assert.equal(r1.status, 400);
    assert.equal(r1.headers.get(PROVIDER_ROUTING_FAILOVER_HEADER), "account");
    assert.equal(r1.headers.has("x-zcode-model-refused"), false);
    await r1.text();
    const r2 = await copilotFix.invoke();
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get("x-zcode-connection-id"), "cp-b");
    await r2.text();
  } finally {
    copilotFix.scheduler.dispose();
  }

  // 3) WorkBuddy request rejection 403 -> does NOT block account and does NOT emit failover
  const wbFix = createPoolFixture(
    "workbuddy",
    [makeAccount("wb-a", "workbuddy"), makeAccount("wb-b", "workbuddy")],
    () =>
      Response.json(
        { error: { code: "workbuddy_channel_rejected", message: "Channel rejected" } },
        { status: 403, headers: { "x-lcode-workbuddy-request-rejection": "true" } },
      ),
    now,
  );
  try {
    const r1 = await wbFix.invoke();
    assert.equal(r1.status, 403);
    assert.equal(r1.headers.has(PROVIDER_ROUTING_FAILOVER_HEADER), false);
    await r1.text();
    const r2 = await wbFix.invoke();
    assert.equal(r2.headers.get("x-zcode-connection-id"), "wb-a");
    await r2.text();
  } finally {
    wbFix.scheduler.dispose();
  }
});

test("single-account or hard session-bound channel never emits x-lcode-routing-failover", async () => {
  const now = { value: 1_000_000 };
  // Single account
  const single = createPoolFixture(
    "minimax",
    [makeAccount("only", "minimax")],
    () => Response.json({ error: { message: "empty" } }, { status: 402 }),
    now,
  );
  try {
    const r = await single.invoke();
    assert.equal(r.status, 402);
    assert.equal(r.headers.has(PROVIDER_ROUTING_FAILOVER_HEADER), false);
    await r.text();
  } finally {
    single.scheduler.dispose();
  }

  // Hard session-bound account after first success
  let turn = 0;
  const bound = createPoolFixture(
    "antigravity-cli",
    [
      makeAccount("ag-a", "antigravity-cli", "provider-session-bound"),
      makeAccount("ag-b", "antigravity-cli", "provider-session-bound"),
    ],
    () => {
      turn++;
      return turn === 1
        ? Response.json({ ok: true }, { status: 200 })
        : Response.json({ error: { message: "quota empty" } }, { status: 402 });
    },
    now,
  );
  try {
    const ok = await bound.invoke("bound-session");
    assert.equal(ok.status, 200);
    await ok.text();
    const fail = await bound.invoke("bound-session");
    assert.equal(fail.status, 402);
    // 已硬绑定到 ag-a 的会话禁止切换账号，因此不签发 failover 头。
    assert.equal(fail.headers.has(PROVIDER_ROUTING_FAILOVER_HEADER), false);
    await fail.text();
  } finally {
    bound.scheduler.dispose();
  }
});

test("OAuth routing diagnostics count probing/uncertain recovery states and reflect newly configured strategy immediately", () => {
  const summary = projectOAuthRoutingDiagnostics(
    "headroom-balance",
    {
      asOf: 50_000,
      blockedCount: 1,
      recoveryCount: 3,
      recoveryTruncated: false,
      feedback: { pending: 0, expired: 0 },
      owner: {
        reservations: 0,
        lastDecision: {
          requestedStrategy: "reliable-first",
          effectiveStrategy: "primary-backup",
          fallbackReason: "quota-unverified",
          outcome: "success",
          phase: "ended",
        },
      },
      recovery: [
        { resource: "r1", revision: 1, phase: "cooling", retryAt: 60_000 },
        { resource: "r2", revision: 2, phase: "probing", retryAt: undefined },
        { resource: "r3", revision: 3, phase: "uncertain", retryAt: undefined },
        { resource: "r4", revision: 4, phase: "healthy", retryAt: undefined },
      ],
    } as never,
    50_000,
  );
  assert.equal(summary.coolingCount, 3);
  assert.equal(summary.requestedStrategy, "headroom-balance");
  assert.equal(summary.effectiveStrategy, "headroom-balance");
  assert.equal(summary.fallbackReason, undefined);
});
