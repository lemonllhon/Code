import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ConfigKey, ConfigScope } from "@lcode/contracts";
import {
  addSuppressedBuiltinInFileConfig,
  ConfigPortImpl,
  createConfigPort,
  createPrioritizedConfig,
  enablePluginsByDefaultInFileConfig,
  loadFileConfig,
  mergeConfigs,
  removePluginEnabledFromFileConfig,
  removePluginFromFileConfig,
  removeSuppressedBuiltinInFileConfig,
  updatePluginEnabledInFileConfig,
  updatePluginOptionsInFileConfig,
  updateUiLocaleInFileConfig,
} from "./index.js";
import { CANONICAL_CUA_PLUGIN_ID } from "./schema.js";
import { withFileLock } from "@lcode/shared/node";

const RETIRED_ZCODE_PLUGIN_ID = "computer-use@zcode-plugins-official";

test("CLI config patches serialize with Host writes and strip retired zcode entries", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-cli-config-owner-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  const initial = {
    plugins: {
      enabledPlugins: {
        [RETIRED_ZCODE_PLUGIN_ID]: true,
        [CANONICAL_CUA_PLUGIN_ID]: false,
      },
    },
  };
  await writeFile(path, JSON.stringify(initial));
  await withFileLock(path, async () => {
    const loaded = loadFileConfig(path).config.plugins?.enabledPlugins;
    assert.equal(loaded?.[CANONICAL_CUA_PLUGIN_ID], false);
    assert.equal(loaded?.[RETIRED_ZCODE_PLUGIN_ID], undefined);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), initial);
  });
  const ids = Array.from({ length: 12 }, (_, i) => "plugin-" + i);
  await Promise.all(ids.map((id) => updatePluginEnabledInFileConfig(path, id, true)));
  const entries = JSON.parse(await readFile(path, "utf8")).plugins.enabledPlugins;
  for (const id of ids) assert.equal(entries[id], true);
  assert.equal(entries[CANONICAL_CUA_PLUGIN_ID], false);
  assert.equal(entries[RETIRED_ZCODE_PLUGIN_ID], undefined);
});

test("configuration store preserves owner notifications, scope and precedence", () => {
  const config = new ConfigPortImpl();
  const seen: unknown[] = [];
  const unsubscribe = config.observe().subscribe(ConfigKey.UiLocale, (value, previous) => {
    seen.push([value, previous]);
  });
  config.set(ConfigKey.UiLocale, "zh-CN");
  assert.deepEqual(seen, [["zh-CN", "en-US"]]);
  assert.equal(config.getSources(ConfigKey.UiLocale)[0]?.scope, ConfigScope.Session);
  unsubscribe();
  config.set(ConfigKey.UiLocale, "en-US");
  assert.equal(seen.length, 1);
  assert.equal(config.getAll().ui.locale, "en-US");
  assert.equal(createConfigPort.length, 1);
  assert.equal(ConfigPortImpl.length, 1);
  assert.equal(loadFileConfig.length, 1);
  assert.equal(updatePluginOptionsInFileConfig.length, 3);

  const merged = mergeConfigs(
    createPrioritizedConfig(
      {
        plugins: {
          dirs: ["user"],
          enabledPlugins: { example: true },
          options: { example: { retained: true } },
        },
      },
      ConfigScope.User,
    ),
    createPrioritizedConfig(
      { plugins: { dirs: ["project"], options: { example: { newOption: 1 } } } },
      ConfigScope.Project,
    ),
  );
  assert.deepEqual(merged.plugins?.dirs, ["user", "project"]);
  assert.deepEqual(merged.plugins?.enabledPlugins, { example: true });
  assert.deepEqual(merged.plugins?.options, { example: { retained: true, newOption: 1 } });
});

test("file configuration purges retired zcode keys while preserving LCode fields and option patches", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-file-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  await writeFile(
    path,
    JSON.stringify({
      custom: { retained: true },
      ui: { theme: "dark" },
      plugins: {
        enabledPlugins: {
          [RETIRED_ZCODE_PLUGIN_ID]: true,
          [CANONICAL_CUA_PLUGIN_ID]: false,
        },
        options: {
          [RETIRED_ZCODE_PLUGIN_ID]: { obsolete: true },
          [CANONICAL_CUA_PLUGIN_ID]: { retained: "fixture-value", clear: true },
        },
        suppressedBuiltins: [RETIRED_ZCODE_PLUGIN_ID, CANONICAL_CUA_PLUGIN_ID],
        extraKnownMarketplaces: {
          "zcode-plugins-official": {
            source: {
              source: "url",
              url: "https://cdn-zcode.z.ai/lcode/official-plugin/marketplace.json",
            },
          },
        },
      },
    }),
  );
  const loaded = loadFileConfig(path);
  assert.equal(loaded.loaded, true);
  assert.equal(loaded.config.plugins?.enabledPlugins?.[CANONICAL_CUA_PLUGIN_ID], false);
  assert.equal(loaded.config.plugins?.enabledPlugins?.[RETIRED_ZCODE_PLUGIN_ID], undefined);
  let persisted = JSON.parse(await readFile(path, "utf8"));
  assert.equal(RETIRED_ZCODE_PLUGIN_ID in persisted.plugins.enabledPlugins, false);
  assert.equal(RETIRED_ZCODE_PLUGIN_ID in persisted.plugins.options, false);
  assert.deepEqual(persisted.plugins.suppressedBuiltins, [CANONICAL_CUA_PLUGIN_ID]);
  assert.deepEqual(persisted.plugins.extraKnownMarketplaces, {});
  assert.equal(persisted.plugins.options[CANONICAL_CUA_PLUGIN_ID].retained, "fixture-value");
  await updateUiLocaleInFileConfig(path, "zh-CN");
  await updatePluginOptionsInFileConfig(path, CANONICAL_CUA_PLUGIN_ID, { newOption: 2 }, ["clear"]);
  await updatePluginEnabledInFileConfig(path, CANONICAL_CUA_PLUGIN_ID, true);
  const enabled = await enablePluginsByDefaultInFileConfig(path, [
    CANONICAL_CUA_PLUGIN_ID,
    "new-plugin",
  ]);
  assert.deepEqual(enabled.enabledIds, ["new-plugin"]);
  await removePluginEnabledFromFileConfig(path, CANONICAL_CUA_PLUGIN_ID);
  persisted = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(persisted.ui, { theme: "dark", locale: "zh-CN" });
  assert.deepEqual(persisted.custom, { retained: true });
  assert.deepEqual(persisted.plugins.options[CANONICAL_CUA_PLUGIN_ID], {
    retained: "fixture-value",
    newOption: 2,
  });
  assert.equal(CANONICAL_CUA_PLUGIN_ID in persisted.plugins.enabledPlugins, false);
  await addSuppressedBuiltinInFileConfig(path, CANONICAL_CUA_PLUGIN_ID);
  await removeSuppressedBuiltinInFileConfig(path, CANONICAL_CUA_PLUGIN_ID);
  const removed = await removePluginFromFileConfig(path, CANONICAL_CUA_PLUGIN_ID);
  assert.equal(removed.removedOptions, true);
  persisted = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(persisted.plugins.suppressedBuiltins, []);
  assert.equal(CANONICAL_CUA_PLUGIN_ID in persisted.plugins.options, false);
  assert.ok((await readFile(path, "utf8")).endsWith("\n"));
});
