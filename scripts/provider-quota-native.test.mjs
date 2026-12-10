import assert from "node:assert/strict";
import test from "node:test";
import { parseClaudeUsage } from "../packages/provider-node/src/provider-auth/native/claude-quota.ts";
import { quotaRoutingFixture } from "../packages/services/src/domains/providers/testing/providerAccountQuotaRefresh.fixture.ts";

const models = ["sonnet", "opus", "haiku", "claude-sonnet-5", "claude-opus-5", "claude-haiku-5"];
for (const modelId of ["opus", "claude-opus-5"])
  test(`Claude ${modelId}: a Sonnet-only exhausted week never consumes the Opus route`, async (t) => {
    const host = await quotaRoutingFixture(t, "anthropic-messages", 1, "claude", modelId);
    let raw =
      "Current session: 0% used\nCurrent week (all models): 0% used\nCurrent week (Sonnet): 100% used";
    host.setQuota(async () => parseClaudeUsage(raw, Date.now(), models));
    assert.equal((await host.send("first")).status, 200);
    assert.equal((await host.send("second")).status, 200);
    const quota = await host.service.getQuota(host.ids[0]);
    const sonnet = quota.windows.find((window) => window.name.includes("Sonnet"));
    assert.deepEqual(sonnet.includedModelIds, ["sonnet", "claude-sonnet-5"]);
    raw += "\nCurrent week (Opus): 100% used";
    await host.service.getQuota(host.ids[0], true);
    const denied = await host.send("own-week-exhausted");
    assert.equal(denied.status, 409);
    assert.equal(denied.headers.get("x-zcode-routing-reason"), "quota-exhausted");
    assert.equal(host.posts.length, 2);
  });

for (const modelId of ["sonnet", "claude-sonnet-5"])
  test(`Claude ${modelId}: an unknown companion scope cannot soften a verified exhausted family`, async (t) => {
    const host = await quotaRoutingFixture(t, "anthropic-messages", 1, "claude", modelId);
    host.setQuota(async () =>
      parseClaudeUsage(
        "Current session: 0% used\nCurrent week (Sonnet): 100% used\nCurrent week (Unrecognized family): 20% used",
        Date.now(),
        models,
      ),
    );
    const denied = await host.send("known-family-exhausted");
    assert.equal(denied.status, 409);
    assert.equal(denied.headers.get("x-zcode-routing-reason"), "quota-exhausted");
    assert.equal(host.posts.length, 0);
    const quota = await host.service.getQuota(host.ids[0]);
    assert.equal(quota.partial, true);
    const sonnet = quota.windows.find((window) => window.scope === "model");
    assert.equal(sonnet.usedPercent, 100);
    assert.equal(sonnet.quality, "fresh");
    assert.deepEqual(sonnet.includedModelIds, ["sonnet", "claude-sonnet-5"]);
  });

test("Claude all-model week remains a hard constraint and unknown scope is not a global quota", async (t) => {
  const host = await quotaRoutingFixture(t, "anthropic-messages", 1, "claude", "opus");
  let raw = "Current session: 0% used\nCurrent week (all models): 100% used";
  host.setQuota(async () => parseClaudeUsage(raw, Date.now(), models));
  assert.equal((await host.send("all-exhausted")).status, 409);
  raw =
    "Current session: 0% used\nCurrent week (all models): 0% used\nCurrent week (Unrecognized family): 100% used";
  await host.service.getQuota(host.ids[0], true);
  assert.equal((await host.send("unknown-scope")).status, 200);
  const quota = await host.service.getQuota(host.ids[0]);
  const unknown = quota.windows.find((window) => window.scope === "unknown");
  assert.ok(unknown);
  assert.equal(unknown.kind, "informational");
  assert.equal(unknown.quality, "partial");
  assert.deepEqual(unknown.includedModelIds, []);
  assert.equal(quota.partial, true);
  assert.equal(host.posts.length, 1);
});
