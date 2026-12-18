import assert from "node:assert/strict";
import test from "node:test";
import { lcodeSessionRuntimePreferencesResultSchema } from "../../lcode-protocol/index.js";
import {
  providerExecutionPolicySchema,
  resolveProviderExecutionPolicy,
  resolveProviderExecutionPolicyForProvider,
  isSafePrivacyPattern,
} from "./provider-execution-policy.js";

test("global policy is the default and provider overrides merge by section", () => {
  const global = {
    context: { targetTokens: 128_000, mode: "custom" as const },
    privacy: { emails: true, words: ["fixture"] },
    providers: {
      "provider-a": { context: { targetTokens: 64_000 } },
      "provider-b": { privacy: { phones: true } },
    },
  };
  const inherited = resolveProviderExecutionPolicy(global);
  assert.equal(inherited.context.targetTokens, 128_000);
  assert.equal(inherited.context.mode, "custom");
  assert.equal(inherited.privacy.secrets, true);
  assert.equal(inherited.privacy.emails, true);
  assert.deepEqual(inherited.privacy.words, ["fixture"]);
  assert.deepEqual(global.privacy.words, ["fixture"]);
  assert.equal(resolveProviderExecutionPolicy().context.targetTokens, 192_000);

  const providerA = resolveProviderExecutionPolicyForProvider(global, "provider-a");
  assert.equal(providerA.context.targetTokens, 64_000);
  assert.equal(providerA.privacy.emails, true, "unspecified privacy inherits global");
  assert.equal(providerA.privacy.phones, false);

  const providerB = resolveProviderExecutionPolicyForProvider(global, "provider-b");
  assert.equal(providerB.context.targetTokens, 128_000, "unspecified context inherits global");
  assert.equal(providerB.privacy.phones, true);
  assert.equal(providerB.privacy.emails, true);

  const unknown = resolveProviderExecutionPolicyForProvider(global, "provider-c");
  assert.deepEqual(unknown, inherited);
  assert.deepEqual(
    resolveProviderExecutionPolicyForProvider(global, undefined),
    inherited,
    "no provider scope keeps the global default",
  );
});
test("invalid targets, oversized values and unsafe rules are rejected before save", () => {
  assert.equal(resolveProviderExecutionPolicy().privacy.media, "allow");
  assert.equal(
    providerExecutionPolicySchema.safeParse({ privacy: { media: "silent" } }).success,
    false,
  );
  assert.equal(
    resolveProviderExecutionPolicyForProvider(
      { privacy: { media: "block" }, providers: { fixture: { privacy: { media: "allow" } } } },
      "fixture",
    ).privacy.media,
    "allow",
  );
  for (const targetTokens of [0, -1, 8_000_001, Infinity, 1.5])
    assert.equal(
      providerExecutionPolicySchema.safeParse({ context: { targetTokens } }).success,
      false,
    );
  for (const pattern of ["(a+)+", "(a|aa)*", "(?=a)a", "(a)\\1", "[", "a**"])
    assert.equal(isSafePrivacyPattern(pattern), false);
  assert.equal(isSafePrivacyPattern("fixture-[A-Z0-9]{8,20}"), true);
  assert.equal(
    providerExecutionPolicySchema.safeParse({ privacy: { words: ["x".repeat(257)] } }).success,
    false,
  );
});

test("media policy survives original runtime preferences wire while omitted fields remain compatible", () => {
  for (const media of [undefined, "allow", "redact", "block", "guide"] as const) {
    const input = {
      nativeSearchEnhancementsEnabled: true,
      providerExecutionPolicy: { privacy: media ? { media } : {} },
    };
    const parsed = lcodeSessionRuntimePreferencesResultSchema.parse(
      JSON.parse(JSON.stringify(input)),
    );
    assert.equal(
      resolveProviderExecutionPolicy(parsed.providerExecutionPolicy).privacy.media,
      media ?? "allow",
    );
  }
  assert.equal(
    lcodeSessionRuntimePreferencesResultSchema.safeParse({
      nativeSearchEnhancementsEnabled: true,
      providerExecutionPolicy: { privacy: { media: "silent" } },
    }).success,
    false,
  );
});

test("redact media options inherit cleanly, validate mirror URLs, and preserve default legacy key set", () => {
  const baseline = resolveProviderExecutionPolicy();
  assert.equal("redactUnreadAction" in baseline.privacy, false);
  assert.equal("ocrEngine" in baseline.privacy, false);
  assert.equal("ocrMirrorUrl" in baseline.privacy, false);

  const policy = {
    privacy: {
      media: "redact" as const,
      redactUnreadAction: "guide" as const,
      ocrEngine: "auto" as const,
      ocrMirrorUrl: "https://hf-mirror.com/",
    },
    providers: {
      strict: { privacy: { redactUnreadAction: "block" as const } },
    },
  };
  const globalEffective = resolveProviderExecutionPolicy(policy);
  assert.equal(globalEffective.privacy.media, "redact");
  assert.equal(globalEffective.privacy.redactUnreadAction, "guide");
  assert.equal(globalEffective.privacy.ocrEngine, "auto");
  assert.equal(globalEffective.privacy.ocrMirrorUrl, "https://hf-mirror.com/");

  const strictEffective = resolveProviderExecutionPolicyForProvider(policy, "strict");
  assert.equal(strictEffective.privacy.media, "redact");
  assert.equal(strictEffective.privacy.redactUnreadAction, "block");
  assert.equal(strictEffective.privacy.ocrMirrorUrl, "https://hf-mirror.com/");

  assert.equal(
    providerExecutionPolicySchema.safeParse({
      privacy: { ocrMirrorUrl: "http://example.com/mirror" },
    }).success,
    false,
  );
  assert.equal(
    providerExecutionPolicySchema.safeParse({
      privacy: { ocrMirrorUrl: "https://user:pass@hf-mirror.com" },
    }).success,
    false,
  );
  assert.equal(
    providerExecutionPolicySchema.safeParse({
      privacy: { ocrMirrorUrl: "http://127.0.0.1:8080" },
    }).success,
    true,
  );
});
