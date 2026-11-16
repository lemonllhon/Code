import assert from "node:assert/strict";
import test from "node:test";
import { createQuotaFacts } from "./quota-facts.mjs";

const cline = "https://api.cline.bot/api/v1/users/";
const app = "https://mimo-server-sgp.xiaomimimo.com/api/user/";
const platform = "https://platform.xiaomimimo.com/api/v1/tokenPlan/";
const exhausted = { windows: [{ name: "Weekly", used: 100 }] };

test("MiniMax consumed bounded reader resolves the CN fallback component", async () => {
  const facts = createQuotaFacts("minimax-code");
  facts.reject("https://agent.minimaxi.com/matrix/api/v1/commerce/get_membership_info");
  const response = facts.observe(
    "https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info",
    Response.json({ has_token_plan: true }),
  );
  const reader = response.body.getReader();
  while (!(await reader.read()).done) {
    /* Consume the original stream as the vendor does. */
  }
  assert.equal((await reader.read()).done, true);
  reader.releaseLock();
  assert.equal(facts.apply(exhausted).partial, undefined);
});

test("cancelled quota reader retains failure without extra reads or clones", async () => {
  const facts = createQuotaFacts("minimax-code");
  let cancelled = 0;
  const response = new Response(
    new ReadableStream({
      cancel() {
        cancelled++;
      },
    }),
  );
  const wrapped = facts.observe(
    "https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info",
    response,
  );
  const reader = wrapped.body.getReader();
  await reader.cancel();
  reader.releaseLock();
  assert.equal(cancelled, 1);
  assert.equal(wrapped, response);
  assert.equal(facts.apply(exhausted).partial, true);
});

test("quota reader overflow stays partial and late EOF cannot mutate a closed operation", async () => {
  const url = "https://agent.minimax.cn/matrix/api/v1/commerce/get_membership_info";
  const oversized = createQuotaFacts("minimax-code");
  const reader = oversized
    .observe(url, Response.json({ padding: "x".repeat(2 * 1024 * 1024) }))
    .body.getReader();
  while (!(await reader.read()).done) {
    /* Overflow keeps bytes unchanged but drops the observation. */
  }
  reader.releaseLock();
  assert.equal(oversized.apply(exhausted).partial, true);

  const late = createQuotaFacts("minimax-code");
  late.reject(url);
  const pending = late.observe(url, Response.json({ has_token_plan: true })).body.getReader();
  const result = late.apply(exhausted);
  while (!(await pending.read()).done) {
    /* This operation has already returned. */
  }
  pending.releaseLock();
  assert.equal(result.partial, true);
});

test("MiniMax reader business failure stays partial and unrelated host cannot resolve it", async () => {
  const facts = createQuotaFacts("minimax-code");
  const url = "https://agent.minimaxi.com/matrix/api/v1/commerce/get_membership_info";
  const response = facts.observe(url, Response.json({ statusInfo: { code: 7 } }));
  const reader = response.body.getReader();
  while (!(await reader.read()).done) {
    /* Keep failure evidence from consumed JSON. */
  }
  reader.releaseLock();
  await facts
    .observe(
      "https://agent.minimax.io/matrix/api/v1/commerce/get_membership_info",
      Response.json({}),
    )
    .text();
  assert.equal(facts.apply(exhausted).partial, true);
});
async function read(facts, url, body, status = 200) {
  return facts.observe(url, Response.json(body, { status })).text();
}

test("Cline balance candidates share one outcome and cannot clear failed Pass", async () => {
  const facts = createQuotaFacts("cline");
  facts.reject(cline + "candidate-a/balance");
  await read(facts, cline + "me", { success: true, data: { id: "candidate-b" } });
  await read(facts, cline + "me/plan/usage-limits", {}, 503);
  await read(facts, cline + "candidate-b/balance", { success: true, data: { balance: 0 } });
  assert.equal(facts.apply(exhausted).partial, true);

  const recovered = createQuotaFacts("cline");
  await read(recovered, cline + "candidate-a/balance", { success: false, error: "private-value" });
  await read(recovered, cline + "candidate-b/balance", { success: true, data: { balance: 0 } });
  await read(recovered, cline + "me/plan/usage-limits", {}, 404);
  assert.deepEqual(recovered.apply(exhausted), exhausted);
});

test("HTTP success business failure follows only the known endpoint envelope", async () => {
  for (const [channel, url, body] of [
    ["cline", cline + "candidate-a/balance", { success: false, error: "private-value" }],
    ["mimo-app", app + "usage", { code: 503, msg: "private-value" }],
    [
      "workbuddy",
      "https://copilot.tencent.com/billing/meter/get-user-resource-summary",
      { code: 503, msg: "private-value" },
    ],
    ["zai", "https://api.z.ai/api/monitor/usage/quota/limit", { code: 503, msg: "private-value" }],
  ]) {
    const facts = createQuotaFacts(channel);
    const response = await read(facts, url, body);
    assert.deepEqual(JSON.parse(response), body);
    const result = facts.apply({ windows: [] });
    assert.equal(result.partial, true, channel);
    assert.equal(result.error, "Quota component request failed", channel);
    assert.equal(JSON.stringify(result).includes("private-value"), false, channel);
  }
  const unrelatedCode = createQuotaFacts("cursor");
  await read(unrelatedCode, "https://api2.cursor.sh/aiserver.v1.DashboardService/GetHardLimit", {
    code: 503,
    hardLimit: 10,
  });
  assert.deepEqual(unrelatedCode.apply(exhausted), exhausted);
});

test("failure without numeric windows yields safe error while success windows survive", async () => {
  for (const raw of [{}, { windows: [] }, { windows: [{ name: "Plan" }] }]) {
    const facts = createQuotaFacts("mimo-app");
    facts.reject(app + "usage");
    assert.deepEqual(facts.apply(raw), {
      ...raw,
      partial: true,
      error: "Quota component request failed",
    });
  }
  const facts = createQuotaFacts("cline");
  facts.reject(cline + "candidate-a/balance");
  assert.deepEqual(facts.apply(exhausted), {
    windows: [{ ...exhausted.windows[0], quality: "fresh" }],
    partial: true,
  });
});

test("MiMo independent Token Plan is optional on App path and enforced on active fallback", async () => {
  for (const path of ["app", "token-plan"]) {
    const facts = createQuotaFacts("mimo-app");
    await read(facts, app + "xiaomi/subscription/self", { code: 0, data: { current: {} } });
    await read(facts, platform + "detail", { code: 0, data: { planName: "Pro", expired: false } });
    await read(facts, platform + "usage", {}, 503);
    assert.deepEqual(facts.apply({ ...exhausted, quotaBillingPath: path }), {
      ...exhausted,
      quotaBillingPath: path,
      ...(path === "token-plan"
        ? { partial: true, windows: [{ ...exhausted.windows[0], quality: "fresh" }] }
        : {}),
    });
  }
  const fallback = createQuotaFacts("mimo-app");
  await read(fallback, app + "usage", {}, 503);
  const raw = {
    quotaBillingPath: "token-plan",
    windows: [{ name: "Token Plan", used: 100 }],
  };
  assert.deepEqual(fallback.apply(raw), raw);
});

test("MiMo successful fixed Token Plan window resolves its own platform auth challenge", async () => {
  const facts = createQuotaFacts("mimo-app");
  await read(facts, platform + "detail", { loginUrl: "https://account.xiaomi.com/fixture" }, 401);
  const raw = {
    quotaBillingPath: "token-plan",
    windows: [{ name: "Token Plan", used: 100 }],
  };
  assert.deepEqual(facts.apply(raw), raw);
});

test("known absent optional components and legitimate no-window reads stay complete", async () => {
  const absent = createQuotaFacts("workbuddy");
  await read(absent, "https://copilot.tencent.com/billing/meter/get-enterprise-user-usage", {
    code: 10001,
    msg: "uid or enterpriseID is empty",
  });
  assert.deepEqual(absent.apply({ windows: [] }), { windows: [] });
  const free = createQuotaFacts("mimo-app");
  await read(free, app + "usage", { code: 0, data: {} });
  free.reject(platform + "detail");
  assert.deepEqual(free.apply({ plan: "Free" }), { plan: "Free" });
});

test("MiniMax workspace fallback success resolves its component while a failed membership stays partial", async () => {
  for (const [channel, host] of [
    ["minimax-code", "agent.minimaxi.com"],
    ["minimax-code-global", "agent.minimax.io"],
  ]) {
    const workspace = `https://${host}/matrix/api/v1/user/get_user_extra_info`;
    const membership = `https://${host}/matrix/api/v1/commerce/get_membership_info`;
    const failed = createQuotaFacts(channel);
    await read(failed, workspace, { workspaces: [] });
    await read(failed, membership, {}, 503);
    assert.equal(failed.apply(exhausted).partial, true);
    const recovered = createQuotaFacts(channel);
    await read(recovered, workspace, {}, 503);
    await read(recovered, membership, { has_token_plan: false });
    assert.deepEqual(recovered.apply({ windows: [] }), { windows: [] });
    const business = createQuotaFacts(channel);
    await read(business, membership, {
      base_resp: { status_code: 500, status_msg: "private-value" },
    });
    assert.deepEqual(business.apply({ windows: [] }), {
      windows: [],
      partial: true,
      error: "Quota component request failed",
    });
  }
});

test("failure observation is endpoint bounded, per operation and closed after apply", async () => {
  const facts = createQuotaFacts("cline");
  for (const url of [
    "http://api.cline.bot/api/v1/users/candidate/balance",
    "https://unrelated.invalid/api/v1/users/candidate/balance",
    cline + "candidate/balance/extra",
    cline + "me/plan/unknown",
  ]) {
    facts.reject(url);
    await read(facts, url, { success: false }, 503);
  }
  assert.deepEqual(facts.apply(exhausted), exhausted);
  facts.reject(cline + "candidate/balance");
  assert.deepEqual(facts.apply(exhausted), exhausted);
  assert.deepEqual(createQuotaFacts("cline").apply(exhausted), exhausted);

  const controller = new AbortController();
  const cancelled = createQuotaFacts("cline", controller.signal);
  const response = cancelled.observe(
    cline + "candidate/balance",
    Response.json({ success: false }),
  );
  controller.abort();
  await response.text();
  assert.deepEqual(cancelled.apply(exhausted), exhausted);
});
