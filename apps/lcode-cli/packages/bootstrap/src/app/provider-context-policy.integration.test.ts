import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type ModelCompletePayload } from "@lcode/contracts";
import { matrixFixture } from "./testing/global-policy-wire-fixture.js";

for (const streaming of ["off", "on"] as const) {
  test(
    `production App ${streaming}: global defaults, per-provider overrides and inheritance reach existing-session requests`,
    { timeout: 60000 },
    async (t) => {
      const f = await matrixFixture(t, streaming);
      const providers = f.providers
        .filter((p) => p.capacity === 1_000_000 && p.id.startsWith("api:"))
        .slice(0, 2);
      assert.equal(providers.length, 2);
      for (const phase of [0, 1, 2, 3] as const) {
        const globalTarget = phase === 0 ? 96000 : 64000;
        const overrideTarget = phase === 0 ? 272000 : 128000;
        f.setPreferences({
          privacyProtectionEnabled: false,
          policy: {
            context: {
              mode: "custom",
              targetTokens: globalTarget,
              enabled: true,
              background: false,
              native: "generic",
            },
            ...(phase === 2
              ? {}
              : {
                  providers: {
                    [providers[0]!.id]: {
                      context: {
                        mode: "custom",
                        targetTokens: overrideTarget,
                        enabled: phase !== 3,
                        background: false,
                        native: "generic",
                      },
                    },
                  },
                }),
          },
        });
        for (const [index, provider] of providers.entries()) {
          await f.app.setModel(
            { providerId: provider.id, modelId: "fixture", options: { reasoningLevel: "off" } },
            { transient: true },
          );
          let complete: ModelCompletePayload | undefined;
          await f.app.submitPrompt(`phase-${phase}`, {
            onEvent: (event) => {
              if (event.type === SessionEventType.ModelComplete)
                complete = event.payload as ModelCompletePayload;
            },
          });
          const policy = complete?.contextSample?.contextPolicy;
          assert.ok(policy, "actual Runtime request publishes its policy observation");
          const target = index === 0 && phase !== 2 ? overrideTarget : globalTarget;
          assert.equal(policy.workingTargetTokens, target);
          assert.equal(policy.thresholdTokens, target);
          assert.equal(policy.enabled, !(index === 0 && phase === 3));
          assert.equal(complete?.contextWindow, provider.capacity);
        }
      }
      // 同一现有会话切换到小窗口：工作目标不能覆盖模型容量。
      const small = f.providers.find((p) => p.id === "custom:openai-responses")!;
      f.setPreferences({
        privacyProtectionEnabled: false,
        policy: {
          context: { mode: "custom", targetTokens: 272000, background: false, native: "generic" },
        },
      });
      await f.app.setModel(
        { providerId: small.id, modelId: "fixture", options: { reasoningLevel: "off" } },
        { transient: true },
      );
      let observed: ModelCompletePayload | undefined;
      await f.app.submitPrompt("small capacity", {
        onEvent: (event) => {
          if (event.type === SessionEventType.ModelComplete)
            observed = event.payload as ModelCompletePayload;
        },
      });
      assert.equal(observed?.contextSample?.contextPolicy?.workingTargetTokens, 272000);
      assert.equal(observed?.contextWindow, 64000);
      assert.ok(observed!.contextSample!.contextPolicy!.thresholdTokens < 64000);
    },
  );
}
