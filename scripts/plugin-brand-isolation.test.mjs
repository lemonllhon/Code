import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isRetiredOfficialPluginMarketplaceSource } from "../packages/shared/src/plugin-marketplaces.ts";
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

const market = "zcode-plugins-official";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lcode-plugin-isolation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

for (const brand of ["zcode", "lcode"]) {
  test(`旧 ${brand} CDN 地址在 known、显式添加和刷新路径全部停用`, async (t) => {
    const storageRoot = await fixture(t);
    const source = {
      source: "url",
      url: `https://cdn-zcode.z.ai/${brand}/official-plugin/marketplace.json`,
    };
    assert.equal(isRetiredOfficialPluginMarketplaceSource(source), true);
    await writeFile(
      join(storageRoot, "known_marketplaces.json"),
      JSON.stringify({
        marketplaces: [{ id: market, name: market, source, pluginCount: 99 }],
      }),
    );
    assert.equal(ensureDefaultPluginMarketplaces(storageRoot)[0].source.source, "builtin");
    assert.equal(
      (await updateMarketplace({ storageRoot, marketplace: market }))[0].source.source,
      "builtin",
    );
    await assert.rejects(addMarketplace({ storageRoot, source }), /源已停用/);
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

test("旧 seed 缓存清理幂等，保留当前 Lemon 版本和第三方安装", async (t) => {
  const storageRoot = await fixture(t);
  for (const [version, marker] of [
    ["0.6.4", ".zcode-plugin-seed.json"],
    ["0.1.0", ".lcode-plugin-seed.json"],
  ]) {
    const root = join(storageRoot, "cache", market, "computer-use", version);
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, marker),
      JSON.stringify({
        marketplace: market,
        plugin: "computer-use",
        pluginVersion: version,
        source: "filesystem",
      }),
    );
  }
  const personal = join(storageRoot, "cache", "personal", "computer-use", "1.0.0");
  await mkdir(personal, { recursive: true });
  await writeFile(join(personal, ".zcode-plugin-seed.json"), "{}");
  const removed = await retireLegacyZCodePluginInventory(storageRoot);
  assert.equal(removed.length, 1);
  await assert.rejects(access(join(storageRoot, "cache", market, "computer-use", "0.6.4")));
  await access(
    join(storageRoot, "cache", market, "computer-use", "0.1.0", ".lcode-plugin-seed.json"),
  );
  await access(personal);
  assert.deepEqual(await retireLegacyZCodePluginInventory(storageRoot), []);
});

test("启动清理删除旧 CDN 快照，但保留有显式安装记录的同源插件", async (t) => {
  const storageRoot = await fixture(t);
  const root = join(storageRoot, "cache", market, "installed", "1.0.0");
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, ".zcode-plugin-seed.json"),
    JSON.stringify({
      marketplace: market,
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
          id: `installed@${market}`,
          name: "installed",
          marketplace: market,
          version: "1.0.0",
          installPath: root,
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
  assert.deepEqual(await retireLegacyZCodePluginInventory(storageRoot), [cdn]);
  await access(root);
  await assert.rejects(access(cdn));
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
  const root = join(storageRoot, "cache", market, "unproven", "1.0.0");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, ".zcode-plugin-seed.json"), "invalid-json");
  assert.deepEqual(await retireLegacyZCodePluginInventory(storageRoot), []);
  await access(root);
});
