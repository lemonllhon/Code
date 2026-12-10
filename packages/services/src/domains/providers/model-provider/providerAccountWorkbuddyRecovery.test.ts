import assert from "node:assert/strict";
import test from "node:test";
import { quotaRoutingFixture } from "#src/domains/providers/testing/providerAccountQuotaRefresh.fixture.js";

for (const channel of ["workbuddy", "workbuddy-ai"])
  for (const protocol of [
    "openai-chat-completions",
    "openai-responses",
    "anthropic-messages",
  ] as const) {
    test(`${channel} ${protocol}: an exhausted credits window excludes only supplier-declared free models`, async (t) => {
      const f = await quotaRoutingFixture(t, protocol, 1, channel);
      f.setQuota(async () => ({
        windows: [
          {
            name: "Credits",
            used: 100,
            amount: 560,
            limit: 560,
            unit: "credits",
            notModels: ["model"],
          },
        ],
      }));
      assert.equal((await f.send("free-first")).status, 200);
      assert.equal((await f.send("free-second")).status, 200);
      assert.equal(f.quotaReads, 1);
      assert.equal(f.posts.length, 2);
      f.setQuota(async () => ({
        windows: [
          {
            name: "Credits",
            used: 100,
            amount: 560,
            limit: 560,
            unit: "credits",
            notModels: ["other"],
          },
        ],
      }));
      await f.service.getQuota(f.ids[0]!, true);
      const paid = await f.send("paid-exhausted");
      assert.equal(paid.status, 409);
      assert.equal(paid.headers.get("x-zcode-routing-reason"), "quota-exhausted");
      assert.equal(f.posts.length, 2);
    });

    test(`${channel} ${protocol}: a recovery deadline reached during policy reread remains retryable`, async (t) => {
      const f = await quotaRoutingFixture(t, protocol, 1, channel);
      await f.service.getQuota(f.ids[0]!);
      f.advance(60_001);
      f.setQuota(async () => {
        throw new Error("fixture quota unavailable");
      });
      assert.equal((await f.send("probe")).status, 200);
      const retryAt = Date.now() + 1000;
      f.setBeforeRouting(() => f.advance(1001));
      const waiting = await f.send("cross-deadline");
      assert.equal(waiting.status, 503);
      const failure = JSON.parse(f.bodies.get("cross-deadline")!).error;
      assert.equal(failure.retryable, true);
      assert.equal(failure.routing.code, "route-cooling");
      assert.equal(failure.routing.dispatch, "unsent");
      assert.equal(failure.routing.retryAt, retryAt);
      assert.ok(failure.routing.retryAt < Date.now());
      assert.equal(f.posts.length, 1);
      assert.equal(f.quotaReads, 2);
      f.setBeforeRouting(undefined);
      f.setQuota(async () => ({ windows: [{ name: "Credits", used: 20 }] }));
      assert.equal((await f.send("recovered")).status, 200);
      assert.equal((await f.send("cached")).status, 200);
      assert.equal(f.quotaReads, 3);
      assert.equal(f.posts.length, 3);
    });
  }
