import assert from "node:assert/strict";
import test from "node:test";
import { RoutingError, RoutingScheduler, type RoutingCandidate } from "../src/routing/index.js";

for (const olderFirst of [true, false])
  test(`concurrent confirmation only tightens the current turn (older first=${olderFirst})`, () => {
    const owner = new RoutingScheduler({ version: 1, strategy: "primary-backup" });
    const a: RoutingCandidate = { id: "a", generation: "1", windows: [], portability: "unknown" };
    const b = { ...a, id: "b" };
    const req = { scopeKey: "actor", turnId: "turn", attemptId: "first" };
    const older = owner.reserve([a, b], req);
    older.dispatch();
    const newer = owner.reserve([a, b], { ...req, attemptId: "second" });
    newer.dispatch();
    if (!olderFirst) newer.finish({ outcome: "success" });
    older.finish({ outcome: "success", portability: "provider-session-bound" });
    if (olderFirst) newer.finish({ outcome: "success" });
    for (const turnId of ["turn", "following"])
      assert.throws(
        () =>
          owner.reserve([{ ...a, unavailable: "quota-exhausted" }, b], {
            ...req,
            turnId,
            attemptId: turnId,
            accountQuotaPolicy: "rebind-if-exhausted",
          }),
        /quota-exhausted/,
      );
    owner.dispose();
  });

for (const portability of ["provider-session-bound", "account-bound"] as const)
  test(`a later response without a cache header cannot drop ${portability}`, () => {
    const owner = new RoutingScheduler({ version: 1, strategy: "primary-backup" });
    const a: RoutingCandidate = { id: "a", generation: "1", windows: [], portability: "unknown" };
    const b = { ...a, id: "b" };
    const req = { scopeKey: "actor", turnId: "first", attemptId: "a1" };
    const first = owner.reserve([a, b], req);
    first.dispatch();
    first.finish({ outcome: "success", portability });
    const next = owner.reserve([a, b], { ...req, attemptId: "a2" });
    next.dispatch();
    next.finish({ outcome: "success" });
    const blocked = [{ ...a, unavailable: "quota-exhausted" }, b];
    const transfer = {
      ...req,
      attemptId: "t1",
      accountQuotaPolicy: "rebind-if-exhausted" as const,
    };
    assert.throws(() => owner.reserve(blocked, transfer), /quota-exhausted/);
    const following = () =>
      owner.reserve(blocked, { ...transfer, turnId: "second", attemptId: "t2" });
    if (portability === "account-bound") following().cancel();
    else assert.throws(following, /quota-exhausted/);
    owner.dispose();
  });

for (const late of [true, false])
  test(`first response can tighten an initially portable binding (late=${late})`, () => {
    const owner = new RoutingScheduler({ version: 1, strategy: "primary-backup" });
    const a: RoutingCandidate = { id: "a", generation: "1", windows: [], portability: "portable" };
    const b = { ...a, id: "b" };
    const request = { scopeKey: "s", turnId: "turn", attemptId: "first" };
    const first = owner.reserve([a, b], request);
    first.dispatch();
    first.finish({ outcome: late ? "unknown" : "success", portability: "account-bound" });
    if (late) first.observeUsage({ outcome: "success" });
    assert.throws(
      () =>
        owner.reserve([{ ...a, unavailable: "quota-exhausted" }, b], {
          ...request,
          attemptId: "next",
        }),
      /quota-exhausted/,
    );
    owner.dispose();
  });

test("a quota transfer must be exclusive, confirmed and reversible before dispatch", () => {
  const owner = new RoutingScheduler({ version: 1, strategy: "primary-backup" });
  const a: RoutingCandidate = { id: "a", generation: "1", windows: [], portability: "unknown" };
  const b = { ...a, id: "b" };
  const request = (attemptId: string) => ({
    scopeKey: "s",
    turnId: "t",
    attemptId,
    accountQuotaPolicy: "rebind-if-exhausted" as const,
  });
  const first = owner.reserve([a, b], request("initial"));
  first.dispatch();
  const empty = { ...a, unavailable: "quota-exhausted" };
  const choose = (attempt: string) => owner.reserve([empty, b], request(attempt));
  assert.throws(() => choose("in-flight"), /quota-exhausted/);
  first.finish({ outcome: "unknown" });
  assert.throws(() => choose("unconfirmed"), /quota-exhausted/);
  first.observeUsage({ outcome: "success" });
  assert.throws(
    () => owner.reserve([{ ...empty, generation: "2" }, b], request("epoch")),
    /binding-blocked/,
  );
  assert.throws(
    () => owner.reserve([{ ...a, unavailable: "route-cooling" }, b], request("cooling")),
    /route-cooling/,
  );
  assert.throws(
    () => owner.reserve([empty, { ...b, unavailable: "route-cooling" }], request("both")),
    /quota-exhausted/,
  );
  const transfer = choose("transfer");
  assert.equal(transfer.routeId, "b");
  transfer.cancel();
  const restored = owner.reserve([b, a], request("restored"));
  assert.equal(restored.routeId, "a");
  restored.cancel();
  const accepted = choose("accepted");
  accepted.dispatch();
  accepted.finish({ outcome: "success" });
  const next = owner.reserve([a, b], { ...request("next"), accountQuotaPolicy: "keep" });
  assert.equal(next.routeId, "b");
  next.cancel();
  owner.dispose();
});

for (const portability of ["account-bound", "provider-session-bound"] as const)
  test(`quota transfer never overrides ${portability}`, () => {
    const owner = new RoutingScheduler({ version: 1, strategy: "primary-backup" });
    const a = { id: "a", generation: "1", windows: [], portability };
    const b = { ...a, id: "b", portability: "unknown" as const };
    const request = { scopeKey: "s", turnId: "t", attemptId: "first" };
    const first = owner.reserve([a, b], request);
    first.dispatch();
    first.finish({ outcome: "success" });
    assert.throws(
      () =>
        owner.reserve([{ ...a, unavailable: "quota-exhausted" }, b], {
          ...request,
          attemptId: "next",
          accountQuotaPolicy: "rebind-if-exhausted",
        }),
      /quota-exhausted/,
    );
    owner.dispose();
  });

for (const portability of ["unknown", "provider-session-bound"] as const) {
  test(`bound ${portability} route admits concurrent requests on the same account`, () => {
    const owner = new RoutingScheduler(
      { version: 1, strategy: "primary-backup" },
      { now: () => 0 },
    );
    const bound: RoutingCandidate = { id: "bound", generation: "1", windows: [], portability };
    const other: RoutingCandidate = { id: "other", generation: "1", windows: [], portability };
    const request = (attemptId: string, turnId = "turn") => ({
      attemptId,
      scopeKey: "same-session",
      turnId,
    });
    const main = owner.reserve([bound, other], request("main"));
    main.dispatch();
    main.finish({ outcome: "success" });
    const title = owner.reserve([bound, other], request("title"));
    title.dispatch();
    const next = request("memory", portability === "provider-session-bound" ? "next-turn" : "turn");
    const plan = owner.plan([other, bound], next);
    assert.deepEqual(plan.routes, ["bound"]);
    assert.equal(plan.excluded.other, "binding-blocked");
    assert.equal(plan.excluded.bound, undefined);
    const concurrent = owner.reserve([other, bound], next);
    assert.equal(concurrent.routeId, "bound");
    assert.equal(owner.routingInFlight("bound"), 2);
    concurrent.cancel();
    title.finish({ outcome: "success" });
    const memory = owner.reserve([other, bound], { ...next, attemptId: "memory-next" });
    assert.equal(memory.routeId, "bound");
    memory.dispatch();
    memory.finish({ outcome: "success" });
    owner.dispose();
  });
}

test("indexed admission preserves the bound account and generation with concurrent requests", () => {
  const owner = new RoutingScheduler({ version: 1, strategy: "primary-backup" }, { now: () => 0 });
  const candidates: RoutingCandidate[] = [
    { id: "bound", generation: "1", windows: [], portability: "unknown" },
    { id: "other", generation: "1", windows: [], portability: "unknown" },
  ];
  owner.setDirectory(
    candidates.map((c) => c.id),
    (id) => candidates.find((c) => c.id === id)!,
  );
  const request = (attemptId: string) => ({ attemptId, scopeKey: "session", turnId: "turn" });
  const main = owner.reserveIndexed(request("main"));
  main.dispatch();
  main.finish({ outcome: "success" });
  const title = owner.reserveIndexed(request("title"));
  title.dispatch();
  const concurrent = owner.reserveIndexed(request("memory"));
  assert.equal(concurrent.routeId, "bound");
  assert.equal(owner.routingInFlight("bound"), 2);
  concurrent.cancel();
  title.finish({ outcome: "success" });
  const memory = owner.reserveIndexed(request("retry"));
  assert.equal(memory.routeId, "bound");
  memory.cancel();
  owner.dispose();
});

test("a present bound account reports cooling even if another account appears first", () => {
  const owner = new RoutingScheduler({ version: 1, strategy: "primary-backup" }, { now: () => 0 });
  const bound: RoutingCandidate = {
    id: "bound",
    generation: "1",
    windows: [],
    portability: "unknown",
  };
  const other: RoutingCandidate = {
    id: "other",
    generation: "1",
    windows: [],
    portability: "unknown",
  };
  const initial = owner.reserve([bound, other], {
    scopeKey: "session",
    turnId: "turn",
    attemptId: "main",
  });
  initial.dispatch();
  initial.finish({ outcome: "success" });
  assert.throws(
    () =>
      owner.reserve([other, { ...bound, unavailable: "route-cooling", availableAt: 1000 }], {
        scopeKey: "session",
        turnId: "turn",
        attemptId: "memory",
      }),
    (error: unknown) => {
      assert.ok(error instanceof RoutingError);
      assert.equal(error.code, "route-cooling");
      assert.equal(error.retryable, true);
      assert.equal(error.details.retryAt, 1000);
      return true;
    },
  );
  owner.dispose();
});

for (const changed of ["missing", "generation"] as const) {
  test(`bound account ${changed} remains a permanent binding denial without fallback`, () => {
    const owner = new RoutingScheduler(
      { version: 1, strategy: "primary-backup" },
      { now: () => 0 },
    );
    const bound: RoutingCandidate = {
      id: "bound",
      generation: "1",
      windows: [],
      portability: "unknown",
    };
    const other: RoutingCandidate = {
      id: "other",
      generation: "1",
      windows: [],
      portability: "unknown",
    };
    const initial = owner.reserve([bound, other], {
      scopeKey: "session",
      turnId: "turn",
      attemptId: "main",
    });
    initial.dispatch();
    initial.finish({ outcome: "success" });
    const candidates = changed === "missing" ? [other] : [other, { ...bound, generation: "2" }];
    assert.equal(
      owner.plan(candidates, { scopeKey: "session", turnId: "turn", attemptId: "next" }).reason,
      "binding-blocked",
    );
    assert.throws(
      () => owner.reserve(candidates, { scopeKey: "session", turnId: "turn", attemptId: "next" }),
      (error: unknown) => {
        assert.ok(error instanceof RoutingError);
        assert.equal(error.code, "binding-blocked");
        assert.equal(error.retryable, false);
        return true;
      },
    );
    owner.dispose();
  });
}
