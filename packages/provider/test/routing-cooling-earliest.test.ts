import assert from "node:assert/strict";
import test from "node:test";
import { RoutingScheduler } from "../src/routing/scheduler.js";

test("cooling deadline uses earliest independent candidate but respects a provider-session binding", () => {
  for (const bound of [false, true]) {
    const owner = new RoutingScheduler(
      { version: 1, strategy: "primary-backup" },
      { now: () => 100 },
    );
    const candidates = ["a", "b"].map((id) => ({
      id,
      generation: "1",
      windows: [],
      portability: bound ? ("provider-session-bound" as const) : ("portable" as const),
    }));
    const request = { attemptId: "one", scopeKey: "s", turnId: "t", workUnits: 1 };
    const first = owner.reserve(candidates, request);
    first.dispatch();
    first.finish({ outcome: "success", workUnits: 1, cacheUntil: 10000 });
    const waiting = candidates.map((candidate, i) => ({
      ...candidate,
      unavailable: "route-cooling",
      availableAt: i === 0 ? 10000 : 200,
    }));
    assert.throws(
      () => owner.reserve(waiting, { ...request, attemptId: "two" }),
      (error: unknown) => {
        assert.equal(
          (error as { details: { retryAt: number } }).details.retryAt,
          bound ? 10000 : 200,
        );
        return true;
      },
    );
    owner.dispose();
  }
});
