import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isRetiredZCodePluginId,
  LCODE_CUA_OFFICIAL_PLUGIN_ID,
} from "../packages/shared/src/domains/extensions/plugin-identity.ts";
import {
  getLCodePluginsOverview,
  resolveLCodePlugins,
  configureLCodePlugin,
  setLCodePluginEnabled,
  uninstallLCodeMarketplacePlugin,
  restoreBuiltinPlugin,
} from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import {
  ensureDefaultPluginMarketplaces,
  loadKnownMarketplacesSync,
  updateMarketplace,
  addMarketplace,
  loadMarketplaceManifestSync,
} from "../apps/lcode-cli/packages/adapters/src/plugins/index.ts";
import { extractPluginReferences } from "../apps/lcode-cli/packages/core/src/plugin-reference/references.ts";
import { findPluginReferenceCatalogEntry } from "../apps/lcode-cli/packages/core/src/plugin-reference/catalog.ts";
import { resolvePluginRuntimeFeatures } from "../apps/lcode-cli/packages/bootstrap/src/app/plugin-runtime-features.ts";
import {
  isOfficialCuaPluginEnabledForWorkspace,
  isPotentialLCodeCuaAgentMcpServer,
} from "../packages/lcode-cua/src/broker/broker-server.js";

const current = LCODE_CUA_OFFICIAL_PLUGIN_ID;
const retired = "computer-use@zcode-plugins-official";
const market = "lcode-plugins-official";
const retiredMarket = "zcode-plugins-official";
const retiredUrl = "https://cdn-zcode.z.ai/lcode/official-plugin/marketplace.json";

async function fixture(t, plugins = {}) {
  const root = await mkdtemp(join(tmpdir(), "cua-identity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    env: {},
    workingDirectory: root,
    pluginStorageRoot: join(root, "plugins"),
    userConfigPath: join(root, "config.json"),
  };
  await writeFile(
    options.userConfigPath,
    JSON.stringify({ plugins, unrelated: { retained: true } }),
  );
  return { root, options };
}

test("Computer Use uses sole lcode-plugins-official identity, data path, and builtin marketplace", async (t) => {
  const { options } = await fixture(t, {
    enabledPlugins: { [retired]: false, "browser-use@lcode-plugins-official": false },
  });
  const data = join(options.pluginStorageRoot, "data", current);
  await mkdir(data, { recursive: true });
  await writeFile(join(data, "fixture.txt"), "retained");
  const outcome = resolveLCodePlugins(options);
  const cua = outcome.plugins.filter((plugin) => plugin.name === "computer-use");
  assert.equal(cua.length, 1);
  assert.equal(cua[0].id, current);
  assert.equal(cua[0].marketplace, market);
  assert.equal(cua[0].enabled, true);
  assert.equal(cua[0].dataPath, data);
  assert.ok(outcome.plugins.every((plugin) => plugin.marketplace === market));
  assert.equal(await readFile(join(data, "fixture.txt"), "utf8"), "retained");
  const overview = getLCodePluginsOverview(options);
  assert.equal(overview.marketplaces.find((item) => item.id === market).source.source, "builtin");
  assert.equal(
    overview.marketplaces.some((item) => item.id === retiredMarket),
    false,
  );
  assert.equal(overview.availablePlugins.filter((item) => item.id === current).length, 1);
  assert.equal(
    overview.availablePlugins.some((item) => item.id === retired),
    false,
  );
});

test("canonical management selectors preserve options, disable and restore; builtins cannot uninstall", async (t) => {
  const { options } = await fixture(t, {
    enabledPlugins: { [current]: true },
    options: { [current]: { retained: "fixture-value" } },
  });
  await configureLCodePlugin({ ...options, pluginId: current, options: { newOption: true } });
  await setLCodePluginEnabled({ ...options, plugin: current, enabled: false });
  const saved = JSON.parse(await readFile(options.userConfigPath, "utf8"));
  assert.equal(saved.plugins.enabledPlugins[current], false);
  assert.deepEqual(saved.plugins.options[current], { retained: "fixture-value", newOption: true });
  assert.deepEqual(saved.unrelated, { retained: true });
  await assert.rejects(
    uninstallLCodeMarketplacePlugin({ ...options, pluginId: current, keepData: true }),
    (error) => error.code === "BUILTIN_PLUGIN_UNINSTALL_FORBIDDEN",
  );
  await writeFile(
    options.userConfigPath,
    JSON.stringify({ ...saved, plugins: { ...saved.plugins, suppressedBuiltins: [current] } }),
  );
  assert.equal(
    resolveLCodePlugins(options).plugins.some((plugin) => plugin.id === current),
    false,
  );
  assert.equal(
    getLCodePluginsOverview(options).restorableBuiltins.some((plugin) => plugin.id === current),
    true,
  );
  await restoreBuiltinPlugin({ ...options, pluginId: current });
  const restored = resolveLCodePlugins(options).plugins.find((plugin) => plugin.id === current);
  assert.ok(restored);
  assert.equal(restored.enabled, false);
});

test("plugin references match exact canonical ID and isolate personal/retired IDs", () => {
  assert.deepEqual(
    extractPluginReferences(`[@电脑控制](plugin://${current}) [@电脑控制](plugin://${current})`)
      .references,
    [current],
  );
  const entry = { pluginId: current, enabled: true };
  assert.equal(findPluginReferenceCatalogEntry({ plugins: [entry] }, current), entry);
  assert.equal(findPluginReferenceCatalogEntry({ plugins: [entry] }, retired), undefined);
  assert.equal(
    findPluginReferenceCatalogEntry({ plugins: [entry] }, "computer-use@personal"),
    undefined,
  );
});

test("workspace disable overrides user enable without changing the user account config", async (t) => {
  const { root, options } = await fixture(t, { enabledPlugins: { [current]: true } });
  const projectConfigPath = join(root, "workspace.json");
  await writeFile(
    projectConfigPath,
    JSON.stringify({ plugins: { enabledPlugins: { [current]: false } } }),
  );
  const userBefore = await readFile(options.userConfigPath, "utf8");
  const plugin = resolveLCodePlugins({ ...options, projectConfigPath }).plugins.find(
    (item) => item.id === current,
  );
  assert.equal(plugin.enabled, false);
  assert.equal(await readFile(options.userConfigPath, "utf8"), userBefore);
});

test("broker enablement and runtime features accept only lcode-plugins-official and reject retired/personal IDs", () => {
  assert.equal(isRetiredZCodePluginId(retired), true);
  assert.equal(
    isPotentialLCodeCuaAgentMcpServer({
      command: "node",
      env: [{ name: "LCODE_PLUGIN_ID", value: current }],
    }),
    true,
  );
  assert.equal(
    isOfficialCuaPluginEnabledForWorkspace({
      env: {},
      userConfig: { plugins: { enabledPlugins: { [current]: true } } },
    }),
    true,
  );
  assert.equal(
    resolvePluginRuntimeFeatures({
      plugins: [{ id: current, enabled: true, rootPath: "/fixture" }],
    }).computerUse,
    true,
  );
  assert.equal(
    resolvePluginRuntimeFeatures({
      plugins: [{ id: retired, enabled: true, rootPath: "/fixture" }],
    }).computerUse,
    undefined,
  );
  assert.equal(
    isOfficialCuaPluginEnabledForWorkspace({
      env: {},
      userConfig: {
        plugins: { enabledPlugins: { [current]: false, "computer-use@personal": true } },
      },
    }),
    false,
  );
  assert.equal(
    isPotentialLCodeCuaAgentMcpServer({
      command: "node",
      env: [{ name: "LCODE_PLUGIN_ID", value: retired }],
    }),
    false,
  );
  assert.equal(
    isPotentialLCodeCuaAgentMcpServer({
      command: "node",
      env: [{ name: "LCODE_PLUGIN_ID", value: "computer-use@personal" }],
    }),
    false,
  );
});

test("retiring zcode-plugins-official purges old marketplace entry while preserving personal sources", async (t) => {
  const { options } = await fixture(t);
  const storageRoot = options.pluginStorageRoot;
  const personal = {
    id: "personal",
    name: "personal",
    pluginCount: 0,
    source: { source: "directory", path: "/fixture/personal" },
  };
  await mkdir(storageRoot, { recursive: true });
  await writeFile(
    join(storageRoot, "known_marketplaces.json"),
    JSON.stringify({
      marketplaces: [
        {
          id: retiredMarket,
          name: retiredMarket,
          source: { source: "url", url: retiredUrl },
          pluginCount: 1,
        },
        personal,
      ],
    }),
  );
  const records = ensureDefaultPluginMarketplaces(storageRoot);
  assert.equal(
    records.some((item) => item.id === retiredMarket),
    false,
  );
  assert.deepEqual(records.find((item) => item.id === market).source, { source: "builtin" });
  assert.deepEqual(
    records.find((item) => item.id === "personal"),
    personal,
  );
  await updateMarketplace({ marketplace: market, storageRoot });
  assert.deepEqual(
    loadKnownMarketplacesSync(storageRoot).find((item) => item.id === market).source,
    { source: "builtin" },
  );
  await assert.rejects(
    addMarketplace({ storageRoot, source: { source: "url", url: retiredUrl } }),
    /停用/,
  );
  assert.deepEqual(loadMarketplaceManifestSync(storageRoot, market).plugins, []);
});
