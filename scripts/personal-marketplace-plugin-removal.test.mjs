import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  addLCodePluginMarketplace,
  getLCodePluginsOverview,
  installLCodeMarketplacePlugin,
  removeLCodePluginMarketplace,
  uninstallLCodeMarketplacePlugin,
  updateLCodePluginMarketplace,
} from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import {
  addPluginMarketplace,
  getPluginsOverview,
  listPlugins,
  removePluginMarketplace,
} from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/plugins.ts";

test("personal catalog deletion survives refresh and explicit re-add restores the selected source", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-personal-market-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { LCODE_DATA_BASE_DIR: join(root, "profile") };
  const options = { env, workingDirectory: root };
  const context = { deps: { env } };
  const workspace = { workspacePath: root, workspaceKey: "personal-market-fixture" };
  const marketplace = "personal";
  const pluginName = "demo";
  const id = `${pluginName}@${marketplace}`;
  const addSource = async (name, names) => {
    const source = join(root, name);
    for (const plugin of names) {
      const manifestRoot = join(source, plugin, ".lcode-plugin");
      await mkdir(manifestRoot, { recursive: true });
      await writeFile(
        join(manifestRoot, "plugin.json"),
        JSON.stringify({ name: plugin, version: "1.0.0" }),
      );
    }
    await writeFile(
      join(source, "marketplace.json"),
      JSON.stringify({ name, plugins: names.map((name) => ({ name, source: `./${name}` })) }),
    );
    await addLCodePluginMarketplace({ ...options, source });
    return source;
  };
  const source = await addSource(marketplace, [pluginName, "other", "third"]);
  await addSource("another-market", [pluginName]);
  const rawManifest = await readFile(join(source, "marketplace.json"), "utf8");
  const target = { ...options, marketplace, pluginName };
  const readIds = () => getLCodePluginsOverview(options).availablePlugins.map((item) => item.id);

  const installed = await installLCodeMarketplacePlugin(target);
  assert.deepEqual(installed.diagnostics, []);
  await assert.rejects(removeLCodePluginMarketplace(target), /installed/i);
  await uninstallLCodeMarketplacePlugin({ ...options, pluginId: id });
  assert.ok(readIds().includes(id));

  const broken = await installLCodeMarketplacePlugin({ ...target, pluginName: "third" });
  assert.deepEqual(broken.diagnostics, []);
  const brokenPath = broken.installedPlugins[0].installPath;
  await unlink(join(brokenPath, ".lcode-plugin", "plugin.json"));
  const { plugins } = await listPlugins(context, { workspace, configScope: "user" });
  assert.equal(plugins.find((plugin) => plugin.id === "third@personal").packageStatus, "missing");

  await Promise.all([
    removePluginMarketplace(context, { workspace, marketplace, pluginName }),
    removePluginMarketplace(context, { workspace, marketplace, pluginName: "third" }),
  ]);
  await removeLCodePluginMarketplace(target);
  const refresh = await updateLCodePluginMarketplace({ ...options, marketplace });
  assert.deepEqual(refresh.diagnostics, []);
  const overview = await getPluginsOverview({ deps: { env: { ...env } } }, { workspace });
  const ids = overview.availablePlugins.map((item) => item.id);
  assert.ok(!ids.includes(id));
  assert.ok(!ids.includes("third@personal"));
  assert.ok(ids.includes("other@personal"));
  assert.ok(ids.includes("demo@another-market"));
  assert.ok(overview.installedPlugins.some((plugin) => plugin.id === "third@personal"));
  assert.equal(await readFile(join(source, "marketplace.json"), "utf8"), rawManifest);
  assert.equal(
    getLCodePluginsOverview(options).marketplaces.find((item) => item.id === marketplace)
      .pluginCount,
    1,
  );
  await assert.rejects(
    removeLCodePluginMarketplace({ ...target, marketplace: "zcode-plugins-official" }),
    /official|built-in/i,
  );

  const invalidSource = join(root, "no-manifest");
  await mkdir(invalidSource);
  await assert.rejects(
    addPluginMarketplace(context, { workspace, source: invalidSource }),
    /marketplace manifest not found/i,
  );
  assert.ok(!readIds().includes(id));
  await removePluginMarketplace(context, { workspace, marketplace: "another-market", pluginName });

  const added = await addPluginMarketplace(context, { workspace, source });
  assert.equal(added.marketplace?.id, marketplace);
  const restoredIds = (await getPluginsOverview(context, { workspace })).availablePlugins.map(
    (entry) => entry.id,
  );
  assert.ok(restoredIds.includes(id));
  assert.ok(restoredIds.includes("third@personal"));
  assert.ok(restoredIds.includes("other@personal"));
  assert.ok(!restoredIds.includes("demo@another-market"));
  await updateLCodePluginMarketplace({ ...options, marketplace });
  assert.ok(readIds().includes(id));

  await removeLCodePluginMarketplace(target);
  assert.ok(!readIds().includes(id));
  await removeLCodePluginMarketplace({ ...options, marketplace });
  assert.ok(!readIds().includes("other@personal"));
  await addLCodePluginMarketplace({ ...options, source });
  assert.ok(readIds().includes(id));
});
