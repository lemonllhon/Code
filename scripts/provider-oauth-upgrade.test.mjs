import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "../packages/provider-node/src/provider-auth/plugins/vendor-test-support.ts";
import { normalizeProviderAccountQuota } from "../packages/services/src/domains/providers/model-provider/providerAccountQuotaNormalization.ts";
import { ProviderAccountScheduler } from "../packages/services/src/domains/providers/model-provider/providerAccountScheduler.ts";

for (const channel of ["qoder", "qoder-cn", "qoder-team"])
  for (const [custom, used, unit, admitted] of [
    [false, 0, "credits", true],
    [true, 0, "credits", true],
    [false, 100, "credits", false],
    [false, 0, "tokens", false],
  ])
    test(`${channel} actual ${custom ? "named" : "default"} sequential pools route correctly (${used} ${unit})`, async () => {
      const { _internal: m } = await loadPatchedVendor("qoder/index.mjs");
      const raw = m.parseUsage({
        displayMode: "qoder",
        qoderUsage: {
          userQuota: { total: 100, used: 100, ...(custom ? { name: "My plan" } : {}) },
          addOnQuota: { total: 100, used, unit },
        },
      });
      const value = normalizeProviderAccountQuota(channel, raw, Date.now());
      const account = { connectionId: "fixture", channelId: channel, generation: 1 };
      const owner = new ProviderAccountScheduler(async () => undefined, {
        peek: () => ({
          revision: 1,
          value: { ...value, connectionId: "fixture", source: "upstream", stale: false },
        }),
      });
      const invoke = () =>
        owner.reserve(
          channel,
          [
            {
              account,
              model: {
                id: "fixture",
                name: "Fixture",
                protocol: "openai-chat-completions",
                baseURL: "https://fixture.invalid/v1",
              },
            },
          ],
          new Request("https://fixture.invalid/v1/chat/completions", {
            method: "POST",
            body: "{}",
          }),
          {
            capability: "single-attempt-routing-v1",
            workspaceKey: "fixture",
            sessionId: "fixture",
            turnId: "fixture",
            attemptId: "fixture",
          },
        );
      try {
        if (admitted) (await invoke()).lease.cancel();
        else await assert.rejects(invoke(), { code: "quota-exhausted" });
      } finally {
        owner.dispose();
      }
    });
