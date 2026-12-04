import assert from "node:assert/strict";
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveLCodePlugins } from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import { OFFICIAL_PLUGIN_DEFINITIONS } from "../apps/lcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts";
import { completeOfficialPluginCacheMigration } from "../apps/lcode-cli/packages/adapters/src/plugins/official-plugin-cache-migration.ts";
import { getPluginCacheDir } from "../apps/lcode-cli/packages/adapters/src/plugins/marketplace-files.ts";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lemon-cache-namespace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storageRoot = join(root, "plugins");
  const userConfigPath = join(root, "config.json");
  await writeFile(
    userConfigPath,
    JSON.stringify({
      plugins: { enabledPlugins: { "computer-use@lcode-plugins-official": false } },
    }),
  );
  const outcome = resolveLCodePlugins({
    workingDirectory: root,
    userConfigPath,
    pluginStorageRoot: storageRoot,
    env: {},
  });
  const targets = outcome.plugins
    .filter((p) => p.source === "official")
    .map((p) => ({
      name: p.name,
      version: p.version,
      rootPath: p.rootPath,
      requiredPaths:
        OFFICIAL_PLUGIN_DEFINITIONS.find((d) => d.name === p.name).requiredSeedPaths ?? [],
    }));
  return { root, storageRoot, userConfigPath, outcome, targets };
}

test("真实插件根、索引与安装缓存统一使用 lcode-plugins-official", async (t) => {
  const { storageRoot, outcome } = await fixture(t);
  assert.equal(
    getPluginCacheDir(storageRoot, "lcode-plugins-official", "computer-use", "0.1.0"),
    join(storageRoot, "cache", "lcode-plugins-official", "computer-use", "0.1.0"),
  );
  assert.equal(
    getPluginCacheDir(storageRoot, "personal", "computer-use", "1.0.0"),
    join(storageRoot, "cache", "personal", "computer-use", "1.0.0"),
  );
  for (const name of ["computer-use", "browser-use", "node-repl-host"]) {
    const version = name === "computer-use" ? "0.1.1" : "0.1.0";
    const plugin = outcome.plugins.find((p) => p.name === name);
    assert.equal(
      plugin.rootPath,
      join(storageRoot, "cache", "lcode-plugins-official", name, version),
    );
    const manifest = JSON.parse(
      await readFile(join(plugin.rootPath, ".lcode-plugin/plugin.json"), "utf8"),
    );
    assert.equal(manifest.version, version);
    assert.equal(manifest.author.name, "Lemon");
  }
  assert.equal(outcome.plugins.find((p) => p.name === "computer-use").enabled, false);
});

test("校验新资产后再清旧 zcode-plugins-official seed 与遗留安装记录；重复执行幂等", async (t) => {
  const { storageRoot, userConfigPath, targets, outcome } = await fixture(t);
  const cua = outcome.plugins.find((p) => p.name === "computer-use");
  const oldRoot = join(storageRoot, "cache", "zcode-plugins-official", "computer-use", "0.1.0");
  await cp(cua.rootPath, oldRoot, { recursive: true });
  for (const [path, field, value] of [
    [".lcode-plugin/plugin.json", "version", "0.1.0"],
    [".lcode-plugin-seed.json", "pluginVersion", "0.1.0"],
    [".lcode-plugin-seed.json", "marketplace", "zcode-plugins-official"],
  ]) {
    const target = join(oldRoot, path);
    const parsed = JSON.parse(await readFile(target, "utf8"));
    parsed[field] = value;
    await writeFile(target, JSON.stringify(parsed));
  }
  const record = {
    id: "computer-use@zcode-plugins-official",
    name: "computer-use",
    marketplace: "zcode-plugins-official",
    version: "0.1.0",
    installPath: oldRoot,
    scope: "user",
    installedAt: "fixture",
  };
  const recordsPath = join(storageRoot, "installed_plugins.json");
  await writeFile(recordsPath, JSON.stringify({ version: 1, plugins: [record] }));
  await mkdir(cua.dataPath, { recursive: true });
  await writeFile(join(cua.dataPath, "retained.txt"), "retained");
  const config = await readFile(userConfigPath, "utf8");
  assert.deepEqual(await completeOfficialPluginCacheMigration(storageRoot, targets), [oldRoot]);
  await assert.rejects(access(oldRoot));
  assert.deepEqual(JSON.parse(await readFile(recordsPath, "utf8")).plugins, []);
  assert.equal(await readFile(userConfigPath, "utf8"), config);
  assert.equal(await readFile(join(cua.dataPath, "retained.txt"), "utf8"), "retained");
  assert.deepEqual(await completeOfficialPluginCacheMigration(storageRoot, targets), []);
});

test("新 SDK 不完整时保留旧目录；无 seed 证明的目录保留", async (t) => {
  const { storageRoot, targets, outcome } = await fixture(t);
  const browser = outcome.plugins.find((p) => p.name === "browser-use");
  const oldRoot = join(storageRoot, "cache", "zcode-plugins-official", "browser-use", "0.1.0");
  await cp(browser.rootPath, oldRoot, { recursive: true });
  await rm(join(browser.rootPath, "scripts/browser-client.mjs"));
  const unknown = join(storageRoot, "cache", "zcode-plugins-official", "computer-use", "custom");
  await mkdir(unknown, { recursive: true });
  assert.deepEqual(await completeOfficialPluginCacheMigration(storageRoot, targets), []);
  await access(oldRoot);
  await access(unknown);
});
