import assert from "node:assert/strict";
import test from "node:test";
import { completeConnectReply, loadPatchedVendor as load } from "./vendor-test-support.ts";

test("WorkBuddy keeps renewable plan credits apart from spent gifts", async () => {
  const { _internal: m } = await load("workbuddy/index.mjs");
  const result = m.usageOf(
    {
      SubscriptionPackageCode: "fixture-plan",
      Packages: [
        { PackageCode: "fixture-plan", CycleTotalCapacity: 1000, CycleUsedCapacity: 100 },
        { PackageCode: "fixture-gift", CycleTotalCapacity: 9000, CycleUsedCapacity: 9000 },
      ],
    },
    "Pro",
    { ai: true },
  );
  // 两个明细都只作展示，账户执行门槛由总额度负责，避免赠额被明细误阻断。
  assert.equal(result.windows.length, 3);
  assert.equal(result.windows[0].amount / result.windows[0].limit, 0.1);
  assert.equal(result.windows[1].name, "Extra credits");
  assert.equal(result.windows[1].aside, true);
  assert.equal(result.windows[0].aside, true);
  assert.equal(result.windows[2].name, "Total credits");
  assert.equal(result.windows[2].amount, 9100);
  assert.equal(result.windows[2].limit, 10000);
  assert.notEqual(result.windows[2].aside, true);
});

test("Kiro bonus credits preserve an exhausted plan's remaining executable path", async () => {
  const { _internal: m } = await load("kiro/index.mjs");
  const result = m.usageOf({
    usageBreakdownList: [
      {
        displayName: "Plan",
        usageLimitWithPrecision: 10,
        currentUsageWithPrecision: 10,
        bonuses: [
          {
            status: "ACTIVE",
            displayName: "Gift",
            currentUsage: 1,
            usageLimit: 5,
            expiresAt: 4102444800,
          },
        ],
      },
    ],
  });
  assert.equal(result.windows.length, 2);
  assert.equal(result.windows[0].aside, true);
  assert.equal(result.windows[1].amount, 1);
  assert.equal(result.windows[1].limit, 5);
});

test("Cursor free grants distinguish CLI, expired and model-scoped credits", async () => {
  const { _internal: m } = await load("cursor/index.mjs");
  const grant = { totalCents: "1000", remainingCents: "500", allowedModelIds: ["fixture-model"] };
  const result = m.credits(
    {},
    [grant, { ...grant, allowedClientTypes: ["glass"] }, { ...grant, expiresAtMs: 1 }],
    ["fixture-model"],
    {},
    2,
  );
  assert.equal(result.windows.length, 2);
  assert.equal(result.all, false);
  assert.deepEqual([...result.covers], ["fixture-model"]);
  assert.equal(result.windows[0].amount, 5);
  assert.equal(result.windows[0].limit, 10);
  assert.equal(result.windows[0].aside, true);
});

test("ZCode empty marketing feeds differ from unreadable lists and banner claims", async () => {
  // 3.17.2 只读营销 feed；保留空/未知/可领取的行为断言，移除已撤销的 preview 端点假设。
  const m = await load("zcode/index.mjs", ["touchPlans"]);
  assert.deepEqual(m.touchPlans(undefined), []);
  assert.equal(m.touchPlans({ deliveries: "invalid" }), null);
  assert.deepEqual(
    m.touchPlans({
      deliveries: [
        {
          banner: {
            buttons: [{ action: { type: "claim_zcode_plan", args: { plan_id: "fixture-gift" } } }],
          },
        },
      ],
    }),
    [{ plan_id: "fixture-gift", name: "fixture-gift" }],
  );
});

test("Grok leaves supported includes intact while dropping unsupported output replay", async () => {
  const { _internal: m } = await load("grok/index.mjs");
  const body = {
    include: ["output.encrypted_content", "reasoning.encrypted_content"],
    input: "fixture",
  };
  const result = JSON.parse(m.rewrite(JSON.stringify(body)));
  assert.deepEqual(result.include, ["reasoning.encrypted_content"]);
  assert.equal(body.include.length, 2);
});

test("Devin single-attempt permit overrides an explicitly enabled cache keepalive", async (t) => {
  const { DevinAuthPlugin, _internal: m } = await load("devin/index.mjs");
  const original = globalThis.fetch;
  let posts = 0;
  const timers = [];
  m.useTimers({
    set: () => {
      const timer = { unref() {} };
      timers.push(timer);
      return timer;
    },
    clear() {},
  });
  t.after(() => {
    m.stopAllKeepalive();
    m.useTimers();
    globalThis.fetch = original;
  });
  globalThis.fetch = async (url) => {
    if (!String(url).endsWith("/GetChatMessage")) return new Response("", { status: 404 });
    posts++;
    const usage = new m.PB().varint(2, 10).varint(3, 1).varint(4, 200).varint(5, 9000);
    return new Response(
      completeConnectReply(
        m.frame(new m.PB().str(3, "fixture").varint(5, 1).bytes(7, usage).done()),
      ),
    );
  };
  const hook = await DevinAuthPlugin({}, { cacheKeepalive: true });
  const loader = await hook.auth.loader(async () => ({ type: "api", key: "fixture" }));
  for (const single of [false, true]) {
    m.stopAllKeepalive();
    timers.length = 0;
    const response = await loader.fetch("https://fixture.invalid/devin/v1/chat/completions", {
      routingSingleAttempt: single,
      method: "POST",
      body: JSON.stringify({ model: "swe-2", messages: [{ role: "user", content: "fixture" }] }),
    });
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(timers.length, single ? 0 : 1);
    assert.equal(m.keeping().length, single ? 0 : 1);
  }
  assert.equal(posts, 2);
});
