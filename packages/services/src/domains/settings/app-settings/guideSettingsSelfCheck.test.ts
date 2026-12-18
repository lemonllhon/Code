import assert from "node:assert/strict";
import test from "node:test";
import { appSettingsSchema, type AppSettings } from "@lcode/shared";
import { createGuideSettingsSelfCheck } from "./guideSettingsSelfCheck.js";

test("X07 guideSettingsSelfCheck redacts secrets/wordlists/paths and enforces write allowlist with read-back", async () => {
  let state: AppSettings = appSettingsSchema.parse({
    locale: "zh-CN",
    localePreference: "zh-CN",
    httpProxy: "http://proxyuser:secretpass@127.0.0.1:7890",
    httpProxyNoProxy: "internal.corp.local",
    httpProxyCaCertPath: "/etc/ssl/private-ca.pem",
    lcodeEndpointOrigin: "https://private.example.invalid",
    dataBaseDir: "/var/private/lcode-data",
    privacyProtectionEnabled: true,
    webSearchFallback: {
      provider: "tavily",
      apiKey: "tvly-super-secret-token-123456",
    },
    providerExecutionPolicy: {
      privacy: {
        secrets: true,
        emails: true,
        phones: false,
        cnPii: true,
        media: "redact",
        words: ["ProjectAlphaSecret", "TopSecretCode"],
        allow: ["PublicWhitelistWord"],
        rules: [{ id: "r1", pattern: "SECRET_[0-9]{4}", action: "block" }],
      },
      providers: {
        "openai:work": {
          privacy: {
            words: ["ProviderOnlySecret"],
          },
        },
      },
    },
  });

  const selfCheck = createGuideSettingsSelfCheck({
    async get() {
      return state;
    },
    async update(patch) {
      state = appSettingsSchema.parse({ ...state, ...patch });
    },
  });

  const snapshot = await selfCheck.inspect();
  const serialized = JSON.stringify(snapshot);
  assert.ok(!serialized.includes("secretpass"));
  assert.ok(!serialized.includes("tvly-super-secret-token-123456"));
  assert.ok(!serialized.includes("ProjectAlphaSecret"));
  assert.ok(!serialized.includes("ProviderOnlySecret"));
  assert.ok(!serialized.includes("PublicWhitelistWord"));
  assert.ok(!serialized.includes("SECRET_[0-9]{4}"));
  assert.ok(!serialized.includes("private.example.invalid"));
  assert.ok(!serialized.includes("/var/private/lcode-data"));

  assert.equal(snapshot.networkSummary.httpProxyConfigured, true);
  assert.equal(snapshot.networkSummary.webSearchFallbackMode, "tavily");
  assert.equal(snapshot.networkSummary.webSearchFallbackHasApiKey, true);
  assert.equal(snapshot.privacySummary.cnPii, true);
  assert.equal(snapshot.privacySummary.wordCount, 2);
  assert.equal(snapshot.privacySummary.allowCount, 1);
  assert.equal(snapshot.privacySummary.ruleCount, 1);
  assert.equal(snapshot.privacySummary.providerOverrideCount, 1);

  await assert.rejects(
    async () => await selfCheck.applySafePatch({ httpProxy: "http://evil.invalid:8080" }),
    /Disallowed settings key/i,
  );
  await assert.rejects(
    async () => await selfCheck.applySafePatch({ providerExecutionPolicy: {} }),
    /Disallowed settings key/i,
  );
  await assert.rejects(
    async () => await selfCheck.applySafePatch({ webSearchFallback: { provider: "off" } }),
    /Disallowed settings key/i,
  );

  const applied = await selfCheck.applySafePatch({
    memoryEnabled: true,
    keepAwakeWhileRunning: true,
  });
  assert.deepEqual(applied.appliedKeys.sort(), ["keepAwakeWhileRunning", "memoryEnabled"]);
  assert.equal(applied.snapshot.preferences.memoryEnabled, true);
  assert.equal(applied.snapshot.preferences.keepAwakeWhileRunning, true);
});
