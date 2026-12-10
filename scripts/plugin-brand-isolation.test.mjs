import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  isRetiredOfficialPluginMarketplaceId,
  isRetiredOfficialPluginMarketplaceSource,
  LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID,
} from "../packages/shared/src/domains/extensions/plugin-marketplaces.ts";
import {
  addMarketplace,
  discoverNodePluginsSync,
  ensureDefaultPluginMarketplaces,
  loadMarketplaceManifestSync,
  updateMarketplace,
} from "../apps/lcode-cli/packages/adapters/src/plugins/index.ts";
import {
  writeBundledOfficialMarketplacePartitionSync,
  writeCdnOfficialMarketplacePartitionSync,
} from "../apps/lcode-cli/packages/adapters/src/plugins/official-marketplace.ts";
import { retireLegacyZCodePluginInventory } from "../apps/lcode-cli/packages/adapters/src/plugins/legacy-plugin-cleanup.ts";

const market = LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID;
const retiredMarket = RETIRED_ZCODE_PLUGIN_MARKETPLACE_ID;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lcode-plugin-isolation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

for (const brand of ["zcode", "lcode"]) {
  test(`旧 ${brand} CDN 地址和退役 zcode 市场在 known、显式添加和刷新路径全部清退`, async (t) => {
    const storageRoot = await fixture(t);
    const source = {
      source: "url",
      url: `https://cdn-zcode.z.ai/${brand}/official-plugin/marketplace.json`,
    };
    assert.equal(isRetiredOfficialPluginMarketplaceSource(source), true);
    assert.equal(isRetiredOfficialPluginMarketplaceId(retiredMarket), true);
    await writeFile(
      join(storageRoot, "known_marketplaces.json"),
      JSON.stringify({
        marketplaces: [{ id: retiredMarket, name: retiredMarket, source, pluginCount: 99 }],
      }),
    );
    const ensured = ensureDefaultPluginMarketplaces(storageRoot);
    assert.equal(ensured.length, 1);
    assert.equal(ensured[0].id, market);
    assert.equal(ensured[0].source.source, "builtin");
    assert.equal(
      (await updateMarketplace({ storageRoot, marketplace: market }))[0].source.source,
      "builtin",
    );
    await assert.rejects(addMarketplace({ storageRoot, source }), /源已停用/);
    await assert.rejects(
      addMarketplace({
        storageRoot,
        source: { source: "settings", marketplace: { name: retiredMarket, plugins: [] } },
      }),
      /permanently retired/i,
    );
  });
}

test("builtin 只展示当前 bundled 内容，旧 CDN 中同名和独有插件均不可见", async (t) => {
  const storageRoot = await fixture(t);
  ensureDefaultPluginMarketplaces(storageRoot);
  writeCdnOfficialMarketplacePartitionSync({
    storageRoot,
    manifest: {
      name: market,
      plugins: [
        { name: "computer-use", version: "0.6.4", source: "legacy" },
        { name: "legacy-only", version: "1", source: "legacy" },
      ],
    },
  });
  writeBundledOfficialMarketplacePartitionSync({
    storageRoot,
    manifest: {
      name: market,
      plugins: [{ name: "computer-use", version: "0.1.0", source: "filesystem" }],
    },
  });
  assert.deepEqual(
    loadMarketplaceManifestSync(storageRoot, market).plugins.map(({ name, version }) => ({
      name,
      version,
    })),
    [{ name: "computer-use", version: "0.1.0" }],
  );
  const merged = JSON.parse(
    await readFile(join(storageRoot, "marketplaces", market, "marketplace.json"), "utf8"),
  );
  assert.equal(
    merged.plugins.some(({ name }) => name === "legacy-only"),
    false,
  );
});

test("未登记的官方缓存不参与发现，即使文件齐全且版本号更大", async (t) => {
  const storageRoot = await fixture(t);
  const path = join(storageRoot, "cache", market, "computer-use", "0.6.4");
  await mkdir(join(path, ".lcode-plugin"), { recursive: true });
  await writeFile(
    join(path, ".lcode-plugin/plugin.json"),
    JSON.stringify({ name: "computer-use", version: "0.6.4" }),
  );
  const outcome = discoverNodePluginsSync({
    storageRoot,
    workingDirectory: storageRoot,
    config: {
      enabled: true,
      dirs: [],
      enabledPlugins: {},
      options: {},
      suppressedBuiltins: [],
    },
  });
  assert.deepEqual(outcome.plugins, []);
});

test("旧 seed 缓存与 zcode 市场目录清理幂等，保留当前 LCode 版本和第三方安装", async (t) => {
  const storageRoot = await fixture(t);
  for (const [namespace, version, marker] of [
    [retiredMarket, "0.6.4", ".zcode-plugin-seed.json"],
    [market, "0.1.0", ".lcode-plugin-seed.json"],
  ]) {
    const root = join(storageRoot, "cache", namespace, "computer-use", version);
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, marker),
      JSON.stringify({
        marketplace: namespace,
        plugin: "computer-use",
        pluginVersion: version,
        source: "filesystem",
      }),
    );
  }
  const legacyMarketDir = join(storageRoot, "marketplaces", retiredMarket);
  await mkdir(legacyMarketDir, { recursive: true });
  await writeFile(
    join(legacyMarketDir, "marketplace.json"),
    JSON.stringify({ name: retiredMarket, plugins: [] }),
  );
  const personal = join(storageRoot, "cache", "personal", "computer-use", "1.0.0");
  await mkdir(personal, { recursive: true });
  await writeFile(join(personal, ".zcode-plugin-seed.json"), "{}");
  const removed = await retireLegacyZCodePluginInventory(storageRoot);
  assert.equal(removed.length, 2);
  await assert.rejects(access(legacyMarketDir));
  await assert.rejects(access(join(storageRoot, "cache", retiredMarket, "computer-use", "0.6.4")));
  await access(
    join(storageRoot, "cache", market, "computer-use", "0.1.0", ".lcode-plugin-seed.json"),
  );
  await access(personal);
  assert.deepEqual(await retireLegacyZCodePluginInventory(storageRoot), []);
});

test("启动清理删除 zcode 市场安装记录与旧 CDN 快照，保留个人市场显式安装", async (t) => {
  const storageRoot = await fixture(t);
  const legacyRoot = join(storageRoot, "cache", retiredMarket, "installed", "1.0.0");
  const personalRoot = join(storageRoot, "cache", "personal", "tool", "1.0.0");
  await mkdir(legacyRoot, { recursive: true });
  await mkdir(personalRoot, { recursive: true });
  await writeFile(
    join(legacyRoot, ".zcode-plugin-seed.json"),
    JSON.stringify({
      marketplace: retiredMarket,
      plugin: "installed",
      pluginVersion: "1.0.0",
      source: "filesystem",
    }),
  );
  await writeFile(
    join(storageRoot, "installed_plugins.json"),
    JSON.stringify({
      version: 1,
      plugins: [
        {
          id: `installed@${retiredMarket}`,
          name: "installed",
          marketplace: retiredMarket,
          version: "1.0.0",
          installPath: legacyRoot,
          scope: "user",
          installedAt: "fixture",
          updatedAt: "fixture",
        },
        {
          id: "tool@personal",
          name: "tool",
          marketplace: "personal",
          version: "1.0.0",
          installPath: personalRoot,
          scope: "user",
          installedAt: "fixture",
          updatedAt: "fixture",
        },
      ],
    }),
  );
  const cdn = join(storageRoot, "marketplaces", market, "cdn-marketplace.json");
  await mkdir(join(storageRoot, "marketplaces", market), { recursive: true });
  await writeFile(cdn, JSON.stringify({ name: market, plugins: [] }));
  const removed = await retireLegacyZCodePluginInventory(storageRoot);
  assert.equal(removed.includes(cdn), true);
  assert.equal(removed.includes(legacyRoot), true);
  await assert.rejects(access(cdn));
  await assert.rejects(access(legacyRoot));
  await access(personalRoot);
  const persistedInstalled = JSON.parse(
    await readFile(join(storageRoot, "installed_plugins.json"), "utf8"),
  );
  assert.deepEqual(
    persistedInstalled.plugins.map((record) => record.id),
    ["tool@personal"],
  );
});

test("用户显式接入自己的独立市场仍可添加和刷新", async (t) => {
  const storageRoot = await fixture(t);
  const source = { source: "settings", marketplace: { name: "lemon-plugins", plugins: [] } };
  await addMarketplace({ storageRoot, source });
  assert.equal(
    (await updateMarketplace({ storageRoot, marketplace: "lemon-plugins" }))[0].id,
    "lemon-plugins",
  );
  await retireLegacyZCodePluginInventory(storageRoot);
  assert.equal(loadMarketplaceManifestSync(storageRoot, "lemon-plugins").name, "lemon-plugins");
});

test("损坏的旧标记不能作为删除依据，也不阻断其他缓存清理", async (t) => {
  const storageRoot = await fixture(t);
  const root = join(storageRoot, "cache", retiredMarket, "unproven", "1.0.0");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, ".zcode-plugin-seed.json"), "invalid-json");
  assert.deepEqual(await retireLegacyZCodePluginInventory(storageRoot), []);
  await access(root);
});
