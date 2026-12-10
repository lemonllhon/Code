import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderSettingsFacade, ProviderSettingsView } from "@lcode/provider";
import { createProviderOutputTokenDiscovery } from "./providerOutputTokenDiscovery.js";

const providerId = "fixture";
const input = { providerId, modelId: "model", workspacePath: "/fixture" };
const view = {
  revision: 1,
  providers: [
    {
      providerId,
      enabled: true,
      issues: [],
      effectiveConfig: { access: { type: "api-key", apiKey: "fixture-key" } },
    },
  ],
} as unknown as ProviderSettingsView;

test("a directory read never runs generation and discards the old provider revision", async () => {
  let current = view;
  const pending = Promise.withResolvers<{
    models: string[];
    outputTokenLimits: Record<string, number>;
  }>();
  const discovery = createProviderOutputTokenDiscovery(
    { getView: () => current } as ProviderSettingsFacade,
    {
      listModels: () => pending.promise,
      async probeApiKeys() {
        return [];
      },
    },
    async () => assert.fail("directory lookup must not generate"),
  );
  const old = discovery.read(input, current);
  current = { ...view, revision: 2 };
  pending.resolve({ models: ["model"], outputTokenLimits: { model: 131072 } });
  assert.deepEqual(await old, { success: true, outputTokens: { source: "unknown" } });
  assert.deepEqual(await discovery.read(input, current), {
    success: true,
    outputTokens: { source: "catalog", maxOutputTokens: 131072 },
  });
});

test("cancel during provider admission prevents a billable measurement from starting", async () => {
  const pending = Promise.withResolvers<ProviderSettingsView>();
  const discovery = createProviderOutputTokenDiscovery(
    { getView: () => view } as ProviderSettingsFacade,
    {
      async listModels() {
        return { models: [] };
      },
      async probeApiKeys() {
        return [];
      },
    },
    async () => assert.fail("cancelled probe must not start"),
  );
  const request = { ...input, outputTokenOperationId: "probe-id" };
  const result = discovery.measure(request, () => pending.promise);
  discovery.cancel(request);
  pending.resolve(view);
  assert.deepEqual(await result, { success: true, outputTokens: { source: "unknown" } });
});
