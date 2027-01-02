import assert from "node:assert/strict";
import test from "node:test";
import { RoutingError } from "@lcode/provider";
import type { AuthWireProtocol } from "@lcode/provider-node";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";

function fixture(channelId: string, protocol: AuthWireProtocol = "openai-responses") {
  let now = 0;
  const owner = new ProviderAccountScheduler(
    async () => ({ version: 1, strategy: "primary-backup" }),
    { peek: () => undefined },
    { now: () => now },
  );
  const routes = ["a", "b"].map((connectionId) => ({
    account: { connectionId, channelId, generation: 1 },
    model: { id: "model", name: "Model", protocol, baseURL: "https://fixture.invalid" },
  }));
  const invocation = (id: string) => ({
    capability: "single-attempt-routing-v1" as const,
    workspaceKey: "workspace",
    sessionId: id,
    turnId: id,
    attemptId: id,
  });
  const reserve = (id: string) =>
    owner.reserve(channelId, routes, new Request("https://fixture.invalid"), invocation(id));
  return {
    owner,
    reserve,
    invocation,
    account: routes[0]!.account,
    advance: (ms: number) => {
      now += ms;
    },
    retryAt: () => owner.readDiagnostics(channelId)!.recovery[0]?.retryAt,
  };
}

const rejection = (headers: Record<string, string> = {}) =>
  Response.json(
    { error: { type: "usage_limit_reached", limit_window_minutes: 10080 } },
    { status: 429, headers: { "retry-after": "437907", ...headers } },
  );

for (const protocol of [
  "openai-responses",
  "openai-chat-completions",
  "anthropic-messages",
] as const)
  test(`every OAuth channel bounds unscoped ${protocol} 429 and admits one recovery probe`, async () => {
    for (const { id } of [...PROVIDER_AUTH_CHANNELS, { id: "plugin-fixture" }]) {
      const f = fixture(id, protocol);
      try {
        const first = await f.reserve("first");
        first.lease.dispatch();
        const response = await first.normalizeResponse(rejection());
        first.observeHeaders(response);
        assert.equal(first.canFailover(response), false);
        assert.equal(response.headers.get("retry-after"), "437907");
        first.finish(f.account, response);
        f.advance(29_999);
        await assert.rejects(
          f.reserve("early"),
          (error) =>
            error instanceof RoutingError &&
            error.code === "route-cooling" &&
            error.details.scope === "provider" &&
            error.details.dispatch === "unsent" &&
            error.details.retryAt === 30_000 &&
            error.details.recoveryState === "cooling",
          id,
        );
        f.advance(1);
        const probe = await f.reserve("probe");
        probe.lease.dispatch();
        await assert.rejects(
          f.reserve("competitor"),
          (error) => error instanceof RoutingError && error.details.recoveryState === "probing",
        );
        probe.finish(f.account, new Response("ok"), true);
        await assert.rejects(
          f.reserve("no-feedback"),
          (error) => error instanceof RoutingError && error.details.recoveryState === "uncertain",
        );
        f.owner.observeUsage(f.invocation("probe"), { outcome: "success" });
        (await f.reserve("healthy")).lease.cancel();
      } finally {
        f.owner.dispose();
      }
    }
  });

test("OAuth Runner-only 429 and HTTP 429 advance the same backoff exactly once", async (t) => {
  const f = fixture("codex");
  t.after(() => f.owner.dispose());
  const usage = { outcome: "failed" as const, statusCode: 429, retryAfterMs: 86_400_000 };
  const first = await f.reserve("sse");
  first.lease.dispatch();
  first.finish(f.account, new Response("event"), true);
  f.owner.observeUsage(f.invocation("sse"), usage);
  assert.equal(f.retryAt(), 30_000);
  f.advance(30_000);
  const second = await f.reserve("probe");
  second.lease.dispatch();
  const response = rejection();
  second.observeHeaders(response);
  f.advance(3_000);
  f.owner.observeUsage(f.invocation("probe"), usage);
  second.finish(f.account, response);
  assert.equal(f.retryAt(), 90_000);
});

test("OAuth retains short waits, explicit provider scope and monthly reset", async (t) => {
  for (const [headers, expected] of [
    [{ "retry-after": "8" }, 8_000],
    [{ "x-lcode-rate-limit-scope": "provider" }, 86_400_000],
    [{ "x-lcode-quota-reset-at": String(9 * 86_400_000) }, 9 * 86_400_000],
  ] as const) {
    const f = fixture("workbuddy");
    t.after(() => f.owner.dispose());
    const first = await f.reserve("first");
    first.lease.dispatch();
    first.finish(f.account, rejection(headers));
    assert.equal(f.retryAt(), expected);
  }
});

test("unscoped Runner feedback cannot turn driver-specific quota rejection into channel cooldown", async (t) => {
  const f = fixture("gemini", "anthropic-messages");
  t.after(() => f.owner.dispose());
  const first = await f.reserve("quota");
  first.lease.dispatch();
  const response = await first.normalizeResponse(
    Response.json({ error: { code: "exceeded_current_quota_error" } }, { status: 429 }),
  );
  assert.equal(response.headers.get("x-lcode-rate-limit-scope"), "key");
  first.observeHeaders(response);
  f.owner.observeUsage(f.invocation("quota"), {
    outcome: "failed",
    statusCode: 429,
    retryAfterMs: 300_000,
  });
  first.finish(f.account, response);
  const alternate = await f.reserve("alternate");
  assert.equal(alternate.lease.routeId, "b");
  alternate.lease.cancel();
});

test("a request-scoped 402 remains local even when the Runner omits the scope", async (t) => {
  const f = fixture("codex");
  t.after(() => f.owner.dispose());
  const first = await f.reserve("request");
  first.lease.dispatch();
  const response = new Response(null, {
    status: 402,
    headers: { "x-lcode-rate-limit-scope": "request" },
  });
  first.observeHeaders(response);
  f.owner.observeUsage(f.invocation("request"), { outcome: "failed", statusCode: 402 });
  first.finish(f.account, response);
  assert.equal(f.owner.readDiagnostics("codex")?.recoveryCount, 0);
});
