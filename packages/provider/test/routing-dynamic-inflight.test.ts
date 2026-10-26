import assert from "node:assert/strict";
import test from "node:test";
import { RoutingScheduler, type RoutingCandidate } from "../src/routing/index.js";

for (const indexed of [false, true])
  for (const known of [false, true])
    test(`dynamic in-flight accounting ignores legacy limits (indexed=${indexed}, known=${known})`, (t) => {
      const owner = new RoutingScheduler({
        version: 1,
        strategy: "primary-backup",
        maxInFlightPerCandidate: 1,
      });
      t.after(() => owner.dispose());
      const candidate: RoutingCandidate = {
        id: "shared-account",
        generation: "1",
        portability: "portable",
        maxInFlight: 1,
        windows: known
          ? [
              {
                resourceId: "requests",
                instanceId: "one",
                revision: 1,
                kind: "rate",
                quality: "fresh",
                remaining: 100,
                limit: 100,
                unit: "requests",
              },
            ]
          : [],
      };
      if (indexed) owner.setDirectory([candidate.id], () => candidate);
      const reserve = (id: string) => {
        const request = { attemptId: id, scopeKey: id };
        return indexed ? owner.reserveIndexed(request) : owner.reserve([candidate], request);
      };
      const leases = Array.from({ length: 12 }, (_, i) => reserve(`attempt-${i}`));
      assert.equal(owner.routingInFlight(candidate.id), leases.length);
      assert.equal(reserve("attempt-0"), leases[0]);
      leases.forEach((lease) => lease.dispatch());
      leases.forEach((lease, i) => {
        const result = { outcome: i % 2 ? ("failed" as const) : ("success" as const) };
        lease.finish(result);
        lease.finish(result);
        lease.cancel();
        assert.equal(owner.routingInFlight(candidate.id), leases.length - i - 1);
      });
      const next = reserve("after-finish");
      next.cancel();
      next.cancel();
      assert.equal(owner.routingInFlight(candidate.id), 0);
    });
