import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  canonicalizeLCodePluginId,
  canonicalizeLCodePluginConfigRecord,
  lcodePluginIdAliases,
  resolveLCodePluginStorageId,
} from "../packages/shared/src/plugin-identity.ts";
import {
  resolveLCodePlugins,
  getLCodePluginsOverview,
} from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import {
  OFFICIAL_PLUGIN_DEFINITIONS,
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
} from "../apps/lcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts";
import { resolvePluginRuntimeFeatures } from "../apps/lcode-cli/packages/bootstrap/src/app/plugin-runtime-features.ts";
import { resolveBuiltInNodeReplMcpServers } from "../apps/lcode-cli/packages/bootstrap/src/app/built-in-node-repl.ts";
import { retireLegacyZCodePluginInventory } from "../apps/lcode-cli/packages/adapters/src/plugins/legacy-plugin-cleanup.ts";
import { collectSeaOfficialPluginAssets } from "../apps/lcode-cli/packages/cli/scripts/sea-official-plugin-assets.mjs";

const current = "browser-use@lcode-plugins-official";
const old = "browser-use@zcode-plugins-official";
const market = "zcode-plugins-official";
const pluginRoot = resolve(import.meta.dirname, "../apps/lcode-cli/packages/browser-use-plugin");

async function fixture(t, plugins = {}) {
  const root = await mkdtemp(join(tmpdir(), "lemon-browser-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    env: {},
    workingDirectory: root,
    userConfigPath: join(root, "config.json"),
    pluginStorageRoot: join(root, "plugins"),
  };
  await writeFile(options.userConfigPath, JSON.stringify({ plugins }));
  return { root, options };
}

test("Lemon Browser Use 的 package、manifest、seed、SEA 与归属说明一致", async (t) => {
  const { root } = await fixture(t);
  const manifest = JSON.parse(
    await readFile(join(pluginRoot, ".lcode-plugin/plugin.json"), "utf8"),
  );
  const pkg = JSON.parse(await readFile(join(pluginRoot, "package.json"), "utf8"));
  const definition = OFFICIAL_PLUGIN_DEFINITIONS.find(({ name }) => name === "browser-use");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(pkg.version, manifest.version);
  assert.equal(pkg.author, "Lemon");
  assert.deepEqual(manifest.author, { name: "Lemon" });
  assert.deepEqual(definition.listing.author, manifest.author);
  assert.equal(definition.version, manifest.version);
  assert.match(await readFile(join(pluginRoot, "NOTICE.md"), "utf8"), /Z\.AI|ZCode/);
  assert.equal(definition.requiredSeedPaths.includes("NOTICE.md"), true);
  const { manifest: sea } = await collectSeaOfficialPluginAssets({
    root: resolve(pluginRoot, "../.."),
    stagingDirectory: join(root, "sea"),
    requireRuntime: true,
  });
  const browser = sea.plugins.find(({ name }) => name === "browser-use");
  assert.equal(browser.version, manifest.version);
  assert.equal(
    browser.files.some(({ path }) => path === "NOTICE.md"),
    true,
  );
});

test("浏览器身份精确迁移，false 优先，同时保留电脑控制及第三方配置", () => {
  assert.equal(canonicalizeLCodePluginId(old), current);
  assert.deepEqual(lcodePluginIdAliases(current), [current, old]);
  assert.equal(resolveLCodePluginStorageId(current), old);
  assert.equal(canonicalizeLCodePluginId("browser-use@personal"), "browser-use@personal");
  assert.deepEqual(
    canonicalizeLCodePluginConfigRecord({
      [old]: true,
      [current]: false,
      "computer-use@zcode-plugins-official": true,
      "browser-use@personal": true,
    }),
    {
      [current]: false,
      "computer-use@lcode-plugins-official": true,
      "browser-use@personal": true,
    },
  );
  assert.equal(DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS.has(current), true);
});

test("干净 seed 只注册 Lemon 0.1.0，默认启用并给宿主注入同一 SDK root", async (t) => {
  const { options } = await fixture(t);
  const outcome = resolveLCodePlugins(options);
  const browser = outcome.plugins.find(({ id }) => id === current);
  assert.equal(browser.version, "0.1.0");
  assert.equal(browser.enabled, true);
  assert.equal(
    browser.rootPath,
    join(options.pluginStorageRoot, "cache", "lcode-plugins-official", "browser-use", "0.1.0"),
  );
  await access(join(browser.rootPath, "NOTICE.md"));
  const host = resolveBuiltInNodeReplMcpServers({
    pluginOutcome: outcome,
    workingDirectory: options.workingDirectory,
  }).node_repl;
  assert.equal(host.env.LCODE_PLUGIN_ROOT, browser.rootPath);
  assert.equal(resolvePluginRuntimeFeatures(outcome).browserUse, true);
  const overview = getLCodePluginsOverview(options);
  assert.equal(overview.availablePlugins.filter(({ id }) => id === current).length, 1);
});

test("旧关闭状态和 Workspace 覆盖有效，第三方同名不能获得浏览器能力", async (t) => {
  const { root, options } = await fixture(t, { enabledPlugins: { [old]: false } });
  assert.equal(
    resolveLCodePlugins(options).plugins.find(({ id }) => id === current).enabled,
    false,
  );
  await writeFile(
    options.userConfigPath,
    JSON.stringify({ plugins: { enabledPlugins: { [current]: true } } }),
  );
  const projectConfigPath = join(root, "project.json");
  await writeFile(
    projectConfigPath,
    JSON.stringify({ plugins: { enabledPlugins: { [old]: false } } }),
  );
  assert.equal(
    resolvePluginRuntimeFeatures(resolveLCodePlugins({ ...options, projectConfigPath })).browserUse,
    undefined,
  );
  assert.deepEqual(
    resolvePluginRuntimeFeatures({
      plugins: [{ id: "browser-use@personal", enabled: true, rootPath: root }],
    }),
    {},
  );
});

test("清理被替代的 Z.ai 浏览器 seed，保留 Lemon 当前版本", async (t) => {
  const { options } = await fixture(t);
  const outcome = resolveLCodePlugins(options);
  const root = join(options.pluginStorageRoot, "cache", market, "browser-use", "0.5.1");
  await mkdir(join(root, ".lcode-plugin"), { recursive: true });
  await writeFile(
    join(root, ".lcode-plugin-seed.json"),
    JSON.stringify({
      marketplace: market,
      plugin: "browser-use",
      pluginVersion: "0.5.1",
      source: "filesystem",
    }),
  );
  await writeFile(
    join(root, ".lcode-plugin/plugin.json"),
    JSON.stringify({ name: "browser-use", version: "0.5.1", author: { name: "Z.ai" } }),
  );
  assert.deepEqual(await retireLegacyZCodePluginInventory(options.pluginStorageRoot), [root]);
  assert.deepEqual(await readdir(join(root, "..")), []);
  await access(
    join(options.pluginStorageRoot, "cache", "lcode-plugins-official", "browser-use", "0.1.0"),
  );
  assert.equal(outcome.plugins.find(({ id }) => id === current).version, "0.1.0");
});
