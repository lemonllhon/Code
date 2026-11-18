import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeProviderAuthConfig } from "@lcode/provider";
import {
  decodeProviderConfigFile,
  encodeProviderConfigFile,
} from "./provider-config-file-codec.js";
import { NodePersonalProviderConfigRepository } from "./personal-provider-config-repository.js";

const oldId = "oauth:agy-cli";
const newId = "oauth:antigravity-cli";
const manual = {
  enabled: true,
  properties: {
    contextWindow: 64000,
    supportsJsonSchemaOutput: false,
    supportsNativeWebSearch: false,
    supportsMidConversationSystem: true,
    inputFormat: { supportsImage: true, supportsVideo: false, supportsPdf: false },
  },
  optionSpecs: {
    reasoningLevel: { values: ["default"], map: "({})" },
    maxOutputTokens: { max: 8192 },
  },
};
const document = (api = false) => ({
  schemaVersion: 1,
  config: {
    providerOrder: [oldId, "other", newId],
    providerConfigRules: {
      providerRules: [
        {
          providerId: oldId,
          providerName: "Legacy custom label",
          enabled: false,
          config: {
            group: "standard-personal",
            access: api
              ? { type: "api-key", apiKey: "fixture-only" }
              : { type: "oauth-account", channelId: "agy-cli", connectionId: "fixture-connection" },
            personalModelIds: ["old-only"],
          },
        },
        { providerId: newId, providerName: "Current label", config: { modelOrder: ["new-first"] } },
      ],
    },
    modelConfigRules: {
      providerModelRules: [
        { providerId: oldId, modelId: "old-only", config: { enabled: false } },
        { providerId: newId, modelId: "shared", config: { enabled: false } },
      ],
      manualProviderModelRules: [
        { providerId: oldId, modelId: "shared", config: manual },
        { providerId: oldId, modelId: "manual-only", config: manual },
      ],
    },
    defaultModelSelection: {
      providerId: oldId,
      modelId: "old-only",
      options: { reasoningLevel: "default" },
    },
  },
});

test("personal CLI rename merges missing provider fields and maps order, default and both model modes", () => {
  const migrated = decodeProviderConfigFile(document());
  assert.deepEqual(migrated.providers.keys(), [newId]);
  const rule = migrated.providers.getRule(newId)!;
  assert.equal(rule.providerName, "Current label");
  assert.equal(rule.enabled, false);
  assert.deepEqual(rule.config.personalModelIds, ["old-only"]);
  assert.deepEqual(rule.config.modelOrder, ["new-first"]);
  assert.equal(rule.config.access?.type, "oauth-account");
  if (rule.config.access?.type === "oauth-account") {
    assert.equal(rule.config.access.channelId, "antigravity-cli");
    assert.equal(rule.config.access.connectionId, "fixture-connection");
  }
  assert.deepEqual(migrated.providerOrder, [newId, "other"]);
  assert.equal(migrated.defaultModelSelection?.providerId, newId);
  assert.equal(migrated.models.getExactRule(newId, "shared")?.type, "provider-model");
  assert.equal(migrated.models.getExactRule(newId, "shared")?.config.enabled, false);
  assert.equal(migrated.models.getExactRule(newId, "manual-only")?.type, "manual-provider-model");
  assert.equal(migrated.models.getExactRule(newId, "old-only")?.config.enabled, false);
  assert.strictEqual(normalizeProviderAuthConfig(migrated), migrated);
  assert.equal(
    migrated.models.rules().some((r) => "providerId" in r && r.providerId === oldId),
    false,
  );
  assert.deepEqual(
    encodeProviderConfigFile(decodeProviderConfigFile(encodeProviderConfigFile(migrated))),
    encodeProviderConfigFile(migrated),
  );
});

test("explicit same-name API provider retains identity, defaults and model rules", () => {
  const original = document(true);
  const decoded = decodeProviderConfigFile(original);
  assert.deepEqual(encodeProviderConfigFile(decoded), original);
});

test("sparse old OAuth overlay migrates without reviving the retired HTTP provider", () => {
  const input = document();
  const oldRule = input.config.providerConfigRules.providerRules[0]!;
  delete (oldRule.config as { access?: unknown }).access;
  const decoded = decodeProviderConfigFile({
    ...input,
    config: {
      ...input.config,
      providerConfigRules: {
        providerRules: [
          ...input.config.providerConfigRules.providerRules,
          {
            providerId: "oauth:antigravity",
            providerName: "Retired HTTP",
            config: { access: { type: "oauth-account", channelId: "antigravity" } },
          },
        ],
      },
    },
  });
  assert.equal(decoded.providers.has(oldId), false);
  assert.equal(decoded.providers.has(newId), true);
  assert.equal(decoded.providers.get("oauth:antigravity")?.access?.type, "oauth-account");
  assert.equal(decoded.defaultModelSelection?.providerId, newId);
  assert.equal(
    normalizeProviderAuthConfig({
      ...decoded,
      savedProviderId: oldId,
      saveGenerations: { [oldId]: "old-generation", [newId]: "current-generation" },
    }).saveGenerations[newId],
    "current-generation",
  );
  assert.equal(
    normalizeProviderAuthConfig({ ...decoded, savedProviderId: oldId }).savedProviderId,
    newId,
  );
});

for (const api of [false, true])
  test(`repository preserves save generations through rename and restart (explicit API ${api})`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "provider-cli-rename-"));
    const filePath = join(directory, "providers.json");
    let repository = new NodePersonalProviderConfigRepository({
      filePath,
      pollingIntervalMs: false,
    });
    t.after(async () => {
      repository.dispose();
      await rm(directory, { recursive: true, force: true });
    });
    await writeFile(filePath, JSON.stringify(document(api)));
    await writeFile(
      `${filePath}.runtime.json`,
      JSON.stringify({ schemaVersion: 1, saveGenerations: { [oldId]: "old-generation" } }),
    );
    const first = await repository.read();
    assert.deepEqual(first.saveGenerations, { [api ? oldId : newId]: "old-generation" });
    repository.dispose();
    repository = new NodePersonalProviderConfigRepository({ filePath, pollingIntervalMs: false });
    const restarted = await repository.read();
    assert.equal(restarted.revision, first.revision);
    assert.deepEqual(restarted.saveGenerations, first.saveGenerations);
    const saved = await repository.update((current) => ({ ...current }));
    assert.deepEqual(saved.saveGenerations, first.saveGenerations);
    assert.equal(saved.revision, first.revision);
    const persisted = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(persisted.config.defaultModelSelection.providerId, api ? oldId : newId);
  });
