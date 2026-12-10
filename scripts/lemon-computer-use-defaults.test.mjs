import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appSettingsSchema } from "../packages/shared/src/domains/settings/validationAppSettings.ts";
import { DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS } from "../packages/shared/src/domains/extensions/plugin-marketplaces.ts";
import { OFFICIAL_PLUGIN_DEFINITIONS } from "../apps/lcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts";
import { resolveLCodePlugins } from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import { isOfficialCuaPluginEnabledForWorkspace } from "../packages/lcode-cua/src/broker/broker-server.js";
const id = "computer-use@lcode-plugins-official";

test("Lemon 电脑控制在 CLI、Settings、Helper broker 中默认开启，入口默认显示", async (t) => {
  assert.equal(
    OFFICIAL_PLUGIN_DEFINITIONS.find(({ name }) => name === "computer-use").defaultEnabled,
    true,
  );
  assert.equal(DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS.has(id), true);
  assert.equal(isOfficialCuaPluginEnabledForWorkspace({ env: {}, userConfig: {} }), true);
  assert.equal(appSettingsSchema.parse({}).computerUseComposerEntryHidden, false);
  assert.equal(
    appSettingsSchema.parse({ computerUseComposerEntryHidden: true })
      .computerUseComposerEntryHidden,
    true,
  );
  const root = await mkdtemp(join(tmpdir(), "lemon-cua-default-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const userConfigPath = join(root, "config.json");
  await writeFile(userConfigPath, "{}");
  const options = {
    env: {},
    userConfigPath,
    workingDirectory: root,
    pluginStorageRoot: join(root, "plugins"),
  };
  assert.equal(
    resolveLCodePlugins(options).plugins.find((plugin) => plugin.id === id).enabled,
    true,
  );
  await writeFile(userConfigPath, JSON.stringify({ plugins: { enabledPlugins: { [id]: false } } }));
  assert.equal(
    resolveLCodePlugins(options).plugins.find((plugin) => plugin.id === id).enabled,
    false,
  );
  // 历史 zcode-plugins-official 键已清退，不再干预当前 LCode 内置开关。
  await writeFile(
    userConfigPath,
    JSON.stringify({
      plugins: { enabledPlugins: { "computer-use@zcode-plugins-official": false } },
    }),
  );
  assert.equal(
    resolveLCodePlugins(options).plugins.find((plugin) => plugin.id === id).enabled,
    true,
  );
});

test("默认开启仍遵守显式关闭、scope、suppression 与产品 gate", () => {
  const enabled = (userConfig, extra = {}) =>
    isOfficialCuaPluginEnabledForWorkspace({ env: {}, userConfig, ...extra });
  assert.equal(
    enabled({ plugins: { enabledPlugins: { [id]: false, "computer-use@personal": true } } }),
    false,
  );
  assert.equal(enabled({ plugins: { enabled: false } }), false);
  assert.equal(enabled({ plugins: { suppressedBuiltins: [id] } }), false);
  assert.equal(
    enabled({}, { workspaceConfig: { plugins: { enabledPlugins: { [id]: false } } } }),
    false,
  );
  assert.equal(enabled({}, { env: { LCODE_CUA_PRODUCT_HELPER: "0" } }), false);
});
