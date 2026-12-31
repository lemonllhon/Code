import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { OFFICIAL_PLUGIN_DEFINITIONS } from "../apps/lcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts";
import {
  resolveLCodePlugins,
  setLCodePluginEnabled,
  uninstallLCodeMarketplacePlugin,
} from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lemon-builtin-lifecycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    env: {},
    workingDirectory: root,
    userConfigPath: join(root, "config.json"),
    pluginStorageRoot: join(root, "plugins"),
  };
  await writeFile(
    options.userConfigPath,
    JSON.stringify({ plugins: { enabledPlugins: {}, options: {} } }),
  );
  return { root, options };
}

test("内置插件可停用，卸载被后端拒绝，配置和实际根目录/data 保持不变", async (t) => {
  const { options } = await fixture(t);
  const plugins = resolveLCodePlugins(options).plugins.filter(
    ({ source }) => source === "official",
  );
  assert.ok(plugins.length >= 3);
  for (const plugin of plugins) {
    await setLCodePluginEnabled({ ...options, plugin: plugin.id, enabled: false });
    assert.equal(
      resolveLCodePlugins(options).plugins.find(({ id }) => id === plugin.id).enabled,
      false,
    );
    const before = await readFile(options.userConfigPath, "utf8");
    await mkdir(plugin.dataPath, { recursive: true });
    const data = join(plugin.dataPath, "retained.txt");
    await writeFile(data, "retained-fixture");
    await assert.rejects(
      uninstallLCodeMarketplacePlugin({ ...options, pluginId: plugin.id }),
      (error) => error.code === "BUILTIN_PLUGIN_UNINSTALL_FORBIDDEN",
    );
    assert.equal(await readFile(options.userConfigPath, "utf8"), before);
    assert.equal(await readFile(data, "utf8"), "retained-fixture");
    const manifest = JSON.parse(
      await readFile(join(plugin.rootPath, ".lcode-plugin/plugin.json"), "utf8"),
    );
    // 不同内置插件独立发版。逐项与各自的发行清单核对，避免硬编码其他插件的版本。
    const definition = OFFICIAL_PLUGIN_DEFINITIONS.find(({ name }) => name === plugin.name);
    assert.ok(definition, plugin.name);
    assert.equal(manifest.version, definition.version, plugin.name);
    assert.equal(manifest.author.name, "Lemon");
    await access(plugin.rootPath);
  }
});

test("第三方同名插件保持可卸载，不按名称或作者误判为内置", async (t) => {
  const { options } = await fixture(t);
  resolveLCodePlugins(options);
  const installPath = join(options.pluginStorageRoot, "cache", "personal", "computer-use", "1.0.0");
  await mkdir(join(installPath, ".lcode-plugin"), { recursive: true });
  await writeFile(
    join(installPath, ".lcode-plugin/plugin.json"),
    JSON.stringify({ name: "computer-use", version: "1.0.0", author: { name: "Lemon" } }),
  );
  await writeFile(
    join(options.pluginStorageRoot, "installed_plugins.json"),
    JSON.stringify({
      version: 1,
      plugins: [
        {
          id: "computer-use@personal",
          name: "computer-use",
          marketplace: "personal",
          version: "1.0.0",
          installPath,
          scope: "user",
          installedAt: "fixture",
          updatedAt: "fixture",
        },
      ],
    }),
  );
  assert.ok(
    await uninstallLCodeMarketplacePlugin({ ...options, pluginId: "computer-use@personal" }),
  );
  await assert.rejects(access(installPath));
});
