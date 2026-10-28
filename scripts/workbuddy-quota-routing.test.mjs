import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createPluginAuthFixtureDriver } from "../packages/provider-node/src/provider-auth/plugins.ts";
import { quotaRoutingFixture } from "../packages/services/src/model-provider/providerAccountQuotaRefresh.fixture.ts";

async function meterFixture(t, channel, readMeter) {
  let reads = 0;
  const calls = [];
  const server = createServer(async (request, response) => {
    for await (const _ of request) {
      /* Consume the synthetic billing request before replying. */
    }
    calls.push(request.url);
    if (request.url === "/billing/meter/get-user-resource-summary") reads++;
    const value = readMeter(request.url);
    response.writeHead(value === undefined ? 404 : 200, {
      "content-type": "application/json",
    });
    response.end(JSON.stringify(value ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const driver = createPluginAuthFixtureDriver(
    channel,
    `http://127.0.0.1:${server.address().port}`,
  );
  assert.ok(driver?.quota);
  t.after(async () => {
    await driver.dispose?.();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    calls,
    get reads() {
      return reads;
    },
    quota: (context) =>
      driver.quota({
        ...context,
        read: async () => ({
          type: "oauth",
          access: "fixture-only",
          refresh: "fixture-only",
          expires: Date.parse("2100-01-01T00:00:00Z"),
        }),
      }),
  };
}

function config(free = false) {
  return {
    code: 0,
    data: {
      agents: [{ name: "cli", models: ["model"] }],
      models: [{ id: "model", name: "Fixture", credits: free ? "0.00" : "1.00" }],
    },
  };
}
function packages(used) {
  return {
    code: 0,
    data: {
      Packages: [
        { CycleTotalCapacity: "560", ...(used === undefined ? {} : { CycleUsedCapacity: used }) },
      ],
    },
  };
}
function route(path, summary, options = {}) {
  if (path === "/billing/meter/get-user-resource-summary") return summary;
  if (path === "/billing/meter/get-enterprise-user-usage") return options.enterprise;
  if (path === "/v3/config") return config(options.free);
  if (path?.endsWith("-packages")) return { code: 0, data: { Accounts: [], TotalCount: 0 } };
}

for (const channel of ["workbuddy", "workbuddy-ai"])
  for (const mixed of [false, true])
    test(`${channel} ${mixed ? "subscription plus" : "standalone"} prepaid wallet remains numeric through real Worker and Host`, async (t) => {
      const f = await quotaRoutingFixture(t, "openai-chat-completions", 1, channel);
      const summary = {
        code: 0,
        data: {
          Packages: [
            ...(mixed ? [{ CycleTotalCapacity: "100", CycleUsedCapacity: "100" }] : []),
            { CycleRemainCapacity: "42" },
          ],
        },
      };
      const meter = await meterFixture(t, channel, (path) => route(path, summary));
      f.setQuota(meter.quota);
      const response = await f.send("wallet-first");
      assert.equal(response.status, 200, f.bodies.get("wallet-first"));
      const quota = await f.service.getQuota(f.ids[0]);
      assert.equal(quota.partial, undefined);
      assert.equal(quota.windows.find((w) => w.kind !== "informational").remaining, 42);
      assert.equal(quota.windows.find((w) => w.kind !== "informational").limit, undefined);
      assert.equal(quota.windows.find((w) => w.kind !== "informational").usedPercent, undefined);
      assert.equal(f.posts.length, 1);
    });

for (const channel of ["workbuddy", "workbuddy-ai"])
  for (const protocol of ["openai-chat-completions", "openai-responses", "anthropic-messages"]) {
    test(`${channel} ${protocol}: the fixed quota hook recovers missing personal usage through real Host admission`, async (t) => {
      const f = await quotaRoutingFixture(t, protocol, 1, channel);
      let used;
      const meter = await meterFixture(t, channel, (path) => route(path, packages(used)));
      f.setQuota(meter.quota);
      assert.equal((await f.send("probe")).status, 200);
      const quota = await f.service.getQuota(f.ids[0]);
      assert.equal(quota.partial, true);
      assert.equal(quota.windows[0].limit, 560);
      assert.equal(quota.windows[0].remaining, undefined);
      const waiting = await f.send("wait");
      assert.equal(waiting.status, 503);
      const failure = JSON.parse(f.bodies.get("wait")).error;
      assert.equal(failure.routing.code, "route-cooling");
      assert.equal(failure.routing.dispatch, "unsent");
      assert.equal(meter.reads, 1);
      assert.equal(f.posts.length, 1);
      used = "112";
      f.advance(1000);
      assert.equal((await f.send("recovered")).status, 200);
      assert.equal((await f.send("cached")).status, 200);
      assert.equal(meter.reads, 2);
      assert.equal(f.posts.length, 3);
      const recovered = await f.service.getQuota(f.ids[0]);
      assert.equal(recovered.partial, undefined);
      assert.equal(recovered.windows[0].remaining, 448);
    });

    test(`${channel} ${protocol}: fixed enterprise fallback keeps its own quota through consecutive Host requests`, async (t) => {
      const f = await quotaRoutingFixture(t, protocol, 1, channel);
      const meter = await meterFixture(t, channel, (path) =>
        route(
          path,
          { code: 0, data: { Packages: [] } },
          {
            enterprise: { code: 0, data: { limitNum: "500", credit: "100" } },
          },
        ),
      );
      f.setQuota(meter.quota);
      assert.equal((await f.send("first")).status, 200);
      assert.equal((await f.send("second")).status, 200);
      const quota = await f.service.getQuota(f.ids[0]);
      assert.equal(quota.partial, undefined);
      assert.equal(quota.windows[0].remaining, 400);
      assert.equal(quota.windows[0].limit, 500);
      assert.equal(meter.reads, 1);
      assert.equal(f.posts.length, 2);
      assert.ok(meter.calls.includes("/billing/meter/get-enterprise-user-usage"));
    });

    test(`${channel} ${protocol}: the fixed model catalog exempts free models but preserves paid exhaustion`, async (t) => {
      const f = await quotaRoutingFixture(t, protocol, 1, channel);
      let free = true;
      const meter = await meterFixture(t, channel, (path) =>
        route(path, packages("560"), { free }),
      );
      f.setQuota(meter.quota);
      assert.equal((await f.send("free-first")).status, 200);
      assert.equal((await f.send("free-second")).status, 200);
      assert.deepEqual((await f.service.getQuota(f.ids[0])).windows[0].excludedModelIds, ["model"]);
      assert.equal(meter.reads, 1);
      free = false;
      await f.service.getQuota(f.ids[0], true);
      const paid = await f.send("paid");
      assert.equal(paid.status, 409);
      assert.equal(paid.headers.get("x-zcode-routing-reason"), "quota-exhausted");
      assert.equal(meter.reads, 2);
      assert.equal(f.posts.length, 2);
    });
  }
