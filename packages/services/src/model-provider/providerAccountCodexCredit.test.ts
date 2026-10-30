import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderAccountQuota } from "@lcode/shared";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";
import { codexCreditResponse } from "./providerAccountCreditRecovery.js";

const now = Date.parse("2026-10-30T00:00:00Z");
const invocation = (attemptId: string) => ({
  capability: "single-attempt-routing-v1" as const,
  workspaceKey: "w",
  sessionId: "s",
  turnId: attemptId,
  attemptId,
});
const routes = ["a", "b"].map((connectionId) => ({
  account: { connectionId, channelId: "codex", generation: 1, routingEpoch: 1 },
  model: {
    id: "gpt-fixture",
    name: "Fixture",
    protocol: "openai-responses" as const,
    baseURL: "https://fixture.invalid",
  },
}));
const request = () =>
  new Request("https://fixture.invalid/responses", { method: "POST", body: "{}" });
const reading = (remaining = 10): ProviderAccountQuota => ({
  connectionId: "a",
  source: "upstream",
  status: "ready",
  stale: false,
  windows: [
    {
      id: "primary_window",
      name: "Allowance",
      kind: "budget",
      stableId: true,
      usedPercent: 100 - remaining,
      resetAt: new Date(now + 3600000).toISOString(),
    },
  ],
});

test("Codex 402 cools only its account and keeps the other candidate immediately available", async () => {
  const scheduler = new ProviderAccountScheduler(
    async () => null,
    { peek: () => ({ revision: 1, value: reading() }) },
    { now: () => now },
  );
  try {
    const first = await scheduler.reserve("codex", routes, request(), invocation("first"));
    first.lease.dispatch();
    const response = await codexCreditResponse(
      new Response("credit exhausted", { status: 402 }),
      "codex",
      undefined,
      now,
    );
    first.observeHeaders(response);
    first.finish(
      routes.find((r) => r.account.connectionId === first.lease.routeId)!.account,
      response,
    );
    const next = await scheduler.reserve("codex", routes, request(), invocation("next"));
    assert.notEqual(next.lease.routeId, first.lease.routeId);
    next.lease.cancel();
    await assert.rejects(
      scheduler.reserve(
        "codex",
        routes.filter((r) => r.account.connectionId === first.lease.routeId),
        request(),
        invocation("blocked"),
      ),
      /route-cooling/,
    );
    assert.equal(scheduler.readDiagnostics("codex")!.recovery[0]!.retryAt, now + 5 * 3600000);
  } finally {
    scheduler.dispose();
  }
});

for (const variant of [
  "same",
  "partial",
  "stale",
  "older",
  "old-period",
  "unchanged",
  "unrelated",
  "fresh",
])
  test(`Codex credit recovery requires a newer complete authoritative renewal (${variant})`, async () => {
    let cached = { revision: 1, value: reading(0) };
    // Baseline is captured at refusal, after the attempt was admitted on an earlier available reading.
    const scheduler = new ProviderAccountScheduler(
      async () => null,
      { peek: () => cached },
      { now: () => now },
    );
    cached = { revision: 1, value: reading() };
    try {
      const first = await scheduler.reserve(
        "codex",
        routes.slice(0, 1),
        request(),
        invocation("first"),
      );
      first.lease.dispatch();
      cached = { revision: 2, value: reading(0) };
      const response = await codexCreditResponse(
        new Response("{}", { status: 402 }),
        "codex",
        cached,
        now,
      );
      first.observeHeaders(response);
      first.finish(routes[0]!.account, response);
      cached = {
        revision: variant === "older" ? 1 : variant === "same" ? 2 : 3,
        value: {
          ...reading(50),
          ...(variant === "partial" ? { partial: true } : {}),
          stale: variant === "stale",
        },
      };
      if (variant === "unrelated")
        cached.value.windows = [{ id: "reset-credits", name: "Resets", remaining: 1 }];
      if (variant === "old-period")
        cached.value.windows[0]!.resetAt = new Date(now - 1000).toISOString();
      if (variant === "unchanged") cached.value = reading(0);
      if (variant === "fresh") {
        const recovered = await scheduler.reserve(
          "codex",
          routes.slice(0, 1),
          request(),
          invocation("recovered"),
        );
        recovered.lease.cancel();
      } else
        await assert.rejects(
          scheduler.reserve("codex", routes.slice(0, 1), request(), invocation("blocked")),
          /route-cooling/,
        );
    } finally {
      scheduler.dispose();
    }
  });

test("credit refusal preserves body/status and bounds reset priority without changing other providers", async () => {
  const reset = now + 2 * 3600000;
  const body = JSON.stringify({ error: { resets_at: reset / 1000 } });
  const response = await codexCreditResponse(
    new Response(body, { status: 402, headers: { "retry-after": "20" } }),
    "codex",
    { revision: 1, value: reading(0) },
    now,
  );
  assert.equal(response.status, 402);
  assert.equal(await response.text(), body);
  assert.equal(response.headers.get("x-lcode-quota-reset-at"), String(reset));
  const other = await codexCreditResponse(
    new Response(body, { status: 402, headers: { "x-lcode-credit-exhausted": "codex" } }),
    "chatgpt-api",
    undefined,
    now,
  );
  assert.equal(other.headers.has("x-lcode-credit-exhausted"), false);
  const long = await codexCreditResponse(
    Response.json({ resets_at: (now + 365 * 86400000) / 1000 }, { status: 402 }),
    "codex",
    undefined,
    now,
  );
  assert.equal(long.headers.get("x-lcode-quota-reset-at"), String(now + 35 * 86400000));
});

test("last spent account does not hide a prior transient candidate's earlier recovery", async () => {
  let time = now;
  const scheduler = new ProviderAccountScheduler(
    async () => null,
    { peek: () => ({ revision: 1, value: reading() }) },
    { now: () => time },
  );
  try {
    const first = await scheduler.reserve("codex", routes, request(), invocation("first"));
    first.lease.dispatch();
    first.finish(
      routes.find((r) => r.account.connectionId === first.lease.routeId)!.account,
      new Response("", { status: 503 }),
    );
    const second = await scheduler.reserve("codex", routes, request(), invocation("second"));
    second.lease.dispatch();
    const response = await second.normalizeResponse(new Response("", { status: 402 }));
    second.observeHeaders(response);
    second.finish(
      routes.find((r) => r.account.connectionId === second.lease.routeId)!.account,
      response,
    );
    await assert.rejects(
      scheduler.reserve("codex", routes, request(), invocation("waiting")),
      (error: unknown) => {
        assert.equal((error as { details: { retryAt: number } }).details.retryAt, now + 1000);
        return true;
      },
    );
    time += 1001;
    const recovered = await scheduler.reserve("codex", routes, request(), invocation("probe"));
    assert.equal(recovered.lease.routeId, first.lease.routeId);
    recovered.lease.cancel();
  } finally {
    scheduler.dispose();
  }
});
