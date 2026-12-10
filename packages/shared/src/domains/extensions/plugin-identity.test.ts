import assert from "node:assert/strict";
import test from "node:test";
import {
  isRetiredZCodePluginId,
  LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID,
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
  LCODE_GUIDE_PLUGIN_ID,
  LCODE_LEMON_VIDEO_STUDIO_PLUGIN_ID,
  LCODE_LEMON_WORKFLOW_PLUGIN_ID,
  LCODE_NODE_REPL_HOST_PLUGIN_ID,
  LCODE_PLUGIN_CREATOR_ID,
  LCODE_SKILL_CREATOR_ID,
  stripRetiredZCodePluginConfigRecord,
} from "./plugin-identity.js";
import {
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  isRetiredOfficialPluginMarketplaceId,
  isRetiredOfficialPluginMarketplaceSource,
  LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID,
} from "./plugin-marketplaces.js";

test("all LCode built-in plugin identities belong solely to lcode-plugins-official", () => {
  assert.equal(LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID, "lcode-plugins-official");
  assert.equal(RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID, "zcode-plugins-official");
  for (const id of [
    LCODE_CUA_OFFICIAL_PLUGIN_ID,
    LCODE_BROWSER_USE_OFFICIAL_PLUGIN_ID,
    LCODE_NODE_REPL_HOST_PLUGIN_ID,
    LCODE_GUIDE_PLUGIN_ID,
    LCODE_PLUGIN_CREATOR_ID,
    LCODE_SKILL_CREATOR_ID,
    LCODE_LEMON_WORKFLOW_PLUGIN_ID,
    LCODE_LEMON_VIDEO_STUDIO_PLUGIN_ID,
  ]) {
    assert.ok(id.endsWith("@lcode-plugins-official"), id);
    assert.equal(isRetiredZCodePluginId(id), false);
  }
  assert.equal(
    [...DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS].every((id) => id.endsWith("@lcode-plugins-official")),
    true,
  );
});

test("retired zcode-plugins-official IDs and CDN sources are rejected and stripped from config records", () => {
  assert.equal(isRetiredOfficialPluginMarketplaceId("zcode-plugins-official"), true);
  assert.equal(isRetiredOfficialPluginMarketplaceId("lcode-plugins-official"), false);
  assert.equal(isRetiredZCodePluginId("computer-use@zcode-plugins-official"), true);
  assert.equal(isRetiredZCodePluginId("computer-use@personal"), false);
  assert.equal(
    isRetiredOfficialPluginMarketplaceSource({
      source: "url",
      url: "https://cdn-zcode.z.ai/lcode/official-plugin/marketplace.json",
    }),
    true,
  );

  const input = {
    "computer-use@zcode-plugins-official": true,
    "documents@zcode-plugins-official": true,
    [LCODE_CUA_OFFICIAL_PLUGIN_ID]: false,
    "third@personal": true,
  };
  assert.deepEqual(stripRetiredZCodePluginConfigRecord(input), {
    [LCODE_CUA_OFFICIAL_PLUGIN_ID]: false,
    "third@personal": true,
  });
});
