import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type ModelCompletePayload, type SessionEvent } from "@lcode/contracts";
import { matrixFixture, syntheticSecret } from "./testing/global-policy-wire-fixture.js";
import type { Protocol } from "./testing/global-policy-wire-response.js";
const protocols: Protocol[] = ["openai-chat-completions", "openai-responses", "anthropic-messages"];
for (const streaming of ["off", "on"] as const)
  test(
    `production App ${streaming}: every catalog provider obeys the global masking switch and compression budget`,
    { timeout: 180000 },
    async (t) => {
      const f = await matrixFixture(t, streaming);
      const ids = new Set<string>();
      let calls = 0;
      for (const [phase, target] of [
        ["initial", 192000],
        ["changed", 96000],
        ["disabled", 96000],
      ] as const) {
        const enabled = phase !== "disabled";
        f.setPreferences({
          privacyProtectionEnabled: enabled,
          policy: {
            context: {
              mode: "custom",
              targetTokens: target,
              enabled,
              background: false,
              native: "generic",
            },
            privacy: { secrets: true, media: "guide" },
          },
        });
        for (const provider of f.providers) {
          const variants =
            provider.config.access?.type === "oauth-account" ? protocols : [undefined];
          for (const protocol of variants) {
            f.setAuthProtocol(protocol);
            ids.add(provider.id);
            const before = f.requests.length;
            const events: ModelCompletePayload[] = [];
            await f.app.setModel(
              { providerId: provider.id, modelId: "fixture", options: { reasoningLevel: "off" } },
              { transient: true },
            );
            const extraSecret = "fixture enhanced password with spaces";
            await f.app.submitPrompt(
              `api_key=${syntheticSecret}\npassword="${extraSecret}"\nAuthorization: Bearer fixture-bearer-material\nredis://:fixture-cache-password@cache.example.test`,
              {
                onEvent: (event) => {
                  if (event.type === SessionEventType.ModelComplete)
                    events.push(event.payload as ModelCompletePayload);
                },
              },
            );
            assert.equal(
              f.requests.length,
              before + 1,
              `${provider.id}/${protocol}: one original Runner POST`,
            );
            calls++;
            const wire = f.requests.at(-1)!;
            assert.equal(wire.providerId, provider.id);
            assert.equal(
              wire.body.includes(syntheticSecret),
              !enabled,
              `${provider.id}/${protocol}/${phase}: wire masking`,
            );
            assert.equal(wire.body.includes("{{LCODE_"), enabled);
            for (const value of [extraSecret, "fixture-bearer-material", "fixture-cache-password"])
              assert.equal(
                wire.body.includes(value),
                !enabled,
                `${provider.id}/${protocol}: enhanced rules on actual wire`,
              );
            assert.ok(
              wire.authorization === "Bearer synthetic-auth-fixture" ||
                wire.apiKey === "synthetic-auth-fixture",
              "actual auth remains untouched",
            );
            const complete = events.at(-1)!;
            assert.ok(complete, provider.id);
            assert.equal(complete.content, syntheticSecret, "provider reply restores locally");
            const context = complete.contextSample?.contextPolicy;
            assert.ok(context, provider.id);
            assert.equal(context.workingTargetTokens, target);
            assert.equal(context.enabled, enabled);
            assert.equal(
              complete.contextWindow,
              provider.capacity,
              "real capacity is not overwritten by global target",
            );
            assert.ok(context.thresholdTokens <= provider.capacity - 13000);
            if (provider.capacity === 1_000_000)
              assert.equal(
                context.thresholdTokens,
                target,
                "global change reaches actual Runtime decision",
              );
            assert.equal(
              Boolean(complete.contextSample?.privacy),
              enabled,
              "safe masking observations follow master switch",
            );
          }
        }
      }
      assert.equal(ids.size, f.providers.length);
      // 新渠道已进入真实注册表；固定旧数量会在完整遍历成功后误报，覆盖数按原目录派生。
      const variantsPerPhase = f.providers.reduce(
        (sum, provider) =>
          sum + (provider.config.access?.type === "oauth-account" ? protocols.length : 1),
        0,
      );
      assert.ok(f.providers.some((provider) => provider.id === "oauth:dumate"));
      assert.equal(calls, variantsPerPhase * 3);
      t.diagnostic(
        `validated ${ids.size} catalog identities; ${calls} real HTTP POSTs across all three protocols`,
      );
    },
  );
for (const protocol of protocols)
  test(
    `${protocol}: globally enabling compression commits a real summary after protected history grows beyond capacity`,
    { timeout: 60000 },
    async (t) => {
      const f = await matrixFixture(t, "on");
      await f.app.setModel(
        {
          providerId: `custom:${protocol}`,
          modelId: "fixture",
          options: { reasoningLevel: "off" },
        },
        { transient: true },
      );
      f.setPreferences({
        privacyProtectionEnabled: true,
        policy: {
          context: {
            enabled: false,
            mode: "custom",
            targetTokens: 8192,
            background: false,
            native: "generic",
          },
        },
      });
      const events: SessionEvent[] = [];
      for (let i = 0; i < 8; i++)
        await f.app.submitPrompt(`round-${i} api_key=${syntheticSecret}\n${"x".repeat(30000)}`, {
          onEvent: (e) => {
            events.push(e);
          },
        });
      assert.equal(
        events.some((e) => e.type === SessionEventType.CompactCompleted),
        false,
        "global automatic off preserves history even under pressure",
      );
      f.setPreferences({
        privacyProtectionEnabled: true,
        policy: {
          context: {
            enabled: true,
            mode: "custom",
            targetTokens: 8192,
            background: false,
            native: "generic",
          },
        },
      });
      const before = f.requests.length;
      await f.app.submitPrompt("continue", {
        onEvent: (e) => {
          events.push(e);
        },
      });
      const boundary = events.find((e) => e.type === SessionEventType.CompactBoundary);
      assert.ok(boundary, "global enable triggers the original compaction pipeline");
      assert.equal(
        (boundary.payload as { compressionMethod: string }).compressionMethod,
        "summary",
      );
      assert.ok(events.some((e) => e.type === SessionEventType.CompactCompleted));
      assert.ok(
        f.requests.length >= before + 2,
        "summary and main inference both traverse real HTTP",
      );
      for (const wire of f.requests)
        assert.ok(
          !wire.body.includes(syntheticSecret),
          "global privacy also covers summary requests",
        );
    },
  );

test(
  "workspace helpers read global protection before the first turn and keep main-turn configuration frozen",
  { timeout: 60000 },
  async (t) => {
    const f = await matrixFixture(t, "off");
    for (const protocol of protocols) {
      const selection = {
        providerId: `custom:${protocol}`,
        modelId: "fixture",
        options: { reasoningLevel: "off" },
      };
      const before = f.requests.length;
      f.setPreferences({
        privacyProtectionEnabled: true,
        policy: { privacy: { secrets: true }, context: { mode: "custom", targetTokens: 96000 } },
      });
      const result = await f.app.generateWorkspaceText({
        selection,
        prompt: `api_key=${syntheticSecret}`,
        querySource: "git_commit_message",
        tools: [],
      });
      assert.equal(result.text, syntheticSecret);
      assert.ok(!f.requests.at(-1)!.body.includes(syntheticSecret));
      assert.equal(f.requests.length, before + 1);
      f.setPreferences({
        privacyProtectionEnabled: true,
        policy: { privacy: { rules: [{ id: "probe", pattern: "^hi$", action: "block" }] } },
      });
      await assert.rejects(f.app.testModelConnectivity({ selection }), /blocked/u);
      assert.equal(
        f.requests.length,
        before + 1,
        "connectivity also reads the global blocking rule",
      );
      f.setPreferences({ privacyProtectionEnabled: false, policy: { privacy: { secrets: true } } });
      await f.app.generateWorkspaceText({
        selection,
        prompt: `api_key=${syntheticSecret}`,
        querySource: "git_commit_message",
        tools: [],
      });
      assert.ok(f.requests.at(-1)!.body.includes(syntheticSecret));
    }
    assert.equal(
      Boolean(await f.store.getSession(f.app.sessionId)),
      false,
      "auxiliary privacy must not create a ghost conversation",
    );
  },
);
