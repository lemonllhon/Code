import assert from "node:assert/strict";
import test from "node:test";
import { account, fixture } from "./backport-test-support.js";

for (const channel of ["zai", "bigmodel"])
  test(`${channel} a future-only Start Plan publishes an authoritative empty catalog and activates through the existing refresh`, async (t) => {
    const now = Math.floor(Date.now() / 1000);
    let active = false;
    const f = await fixture(t, channel, ({ path }) =>
      path.includes("/billing/balance")
        ? {
            json: {
              code: 0,
              data: {
                server_time: now,
                plans: [
                  {
                    user_plan_id: "fixture-plan",
                    plan_id: "start",
                    status: "active",
                    name: "Fixture",
                    starts_at: now + (active ? -60 : 3600),
                    ends_at: now + 86400,
                  },
                ],
                balances: [
                  {
                    user_plan_id: "fixture-plan",
                    plan_id: "start",
                    capabilities: ["model:GLM-5.3-Flash"],
                    total_units: 100,
                    remaining_units: 100,
                    expires_at: now + 86400,
                  },
                ],
              },
            },
          }
        : { status: 503 },
    );
    const a = account({
      type: "oauth",
      access: "fixture-jwt",
      refresh: JSON.stringify({
        site: channel,
        key: "",
        jwt: "fixture-jwt",
        device: "fixture-device",
      }),
    });
    const future = await f.driver.modelCatalog!(a.context);
    assert.deepEqual(future.models, []);
    assert.notEqual(future.fallback, true);
    assert.equal(f.calls.filter((call) => call.path.includes("/billing/balance")).length, 1);
    active = true;
    const current = await f.driver.modelCatalog!(a.context);
    assert.ok(current.models.some((model) => model.id === "GLM-5.3-Flash"));
    assert.equal(f.calls.filter((call) => call.path.includes("/billing/balance")).length, 2);
    assert.ok(f.calls.every((call) => !/\/messages$|\/chat\/completions$/.test(call.path)));
  });
