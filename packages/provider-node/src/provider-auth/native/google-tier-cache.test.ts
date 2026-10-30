import assert from "node:assert/strict";
import test from "node:test";
import { GoogleModels } from "./google-models.js";
import { ProviderRequestError } from "./common.js";

for (const status of [400, 429, 503])
  test(`Antigravity caches only vendor tier rejection (${status}) and isolates credentials`, async () => {
    const tiers: unknown[] = [];
    const catalog = new GoogleModels(
      "antigravity",
      async (_grant, _method, body) => {
        const tier = (body.entitlement as { userTier?: string } | undefined)?.userTier;
        tiers.push(tier);
        if (tier) throw new ProviderRequestError(status, "INVALID_ARGUMENT");
        return { models: { "fixture-model": { displayName: "Fixture" } } };
      },
      async () => Response.json({}),
    );
    const grant = {
      type: "oauth" as const,
      refresh: "fixture",
      projectId: "project",
      paidTier: "g1-pro-tier",
    };
    const signal = new AbortController().signal;
    await catalog.models(grant, signal);
    await catalog.models(grant, signal);
    assert.equal(tiers.filter(Boolean).length, status === 400 ? 1 : 2);
    await catalog.models({ ...grant, refresh: "fixture-other" }, signal);
    assert.equal(tiers.filter(Boolean).length, status === 400 ? 2 : 3);
  });
