import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  addLCodePluginMarketplace,
  installLCodeMarketplacePlugin,
  setLCodePluginEnabled,
} from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import {
  getPluginsOverview,
  listPlugins,
} from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/plugins.ts";
import { getPluginReferenceCatalog } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/plugin-reference-catalog.ts";
import {
  lcodePluginsListResultSchema,
  lcodePluginsOverviewResultSchema,
  lcodePluginsReferenceCatalogResultSchema,
} from "../packages/shared/src/lcode-protocol/index.ts";

test("个人市场安装前读取目录图标，安装后插件列表和引用目录读取包图标", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-plugin-package-icons-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = join(root, "profile");
  const env = { LCODE_DATA_BASE_DIR: profile };
  const context = { deps: { env } };
  const options = { env, workingDirectory: root };
  const params = { workspace: { workspacePath: root, workspaceKey: root } };
  const marketplace = join(root, "market");
  const plugin = join(marketplace, "project-helper");
  const pluginId = "project-helper@fixture-icons";
  const svg = (size) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"/>`;
  const icon = (size) => `data:image/svg+xml;base64,${Buffer.from(svg(size)).toString("base64")}`;
  await mkdir(join(plugin, ".lcode-plugin"), { recursive: true });
  await mkdir(join(plugin, "assets"), { recursive: true });
  await writeFile(join(plugin, "assets", "icon.svg"), svg(8));
  await writeFile(join(plugin, "assets", "preview.svg"), svg(16));
  await writeFile(
    join(plugin, ".lcode-plugin", "plugin.json"),
    JSON.stringify({
      name: "project-helper",
      version: "1.1.0",
      icon: "assets/icon.svg",
    }),
  );
  await writeFile(
    join(marketplace, "marketplace.json"),
    JSON.stringify({
      name: "fixture-icons",
      plugins: [
        {
          name: "project-helper",
          source: "./project-helper",
          icon: "./project-helper/assets/preview.svg",
        },
      ],
    }),
  );

  await addLCodePluginMarketplace({ ...options, source: join(marketplace, "marketplace.json") });
  const overview = lcodePluginsOverviewResultSchema.parse(
    await getPluginsOverview(context, params),
  );
  const preview = overview.availablePlugins.find((entry) => entry.id === pluginId);
  assert.equal(preview?.installed, false);
  assert.equal(preview?.listing?.icon, icon(16));

  const install = await installLCodeMarketplacePlugin({
    ...options,
    marketplace: "fixture-icons",
    pluginName: "project-helper",
  });
  assert.deepEqual(install.diagnostics, []);
  const previous = await listPlugins(context, params);
  assert.equal(previous.plugins.find((entry) => entry.id === pluginId)?.packageIcon, undefined);
  const installed = lcodePluginsListResultSchema.parse(await listPlugins(context, params, true));
  assert.equal(installed.plugins.find((entry) => entry.id === pluginId)?.packageIcon, icon(8));
  const references = lcodePluginsReferenceCatalogResultSchema.parse(
    await getPluginReferenceCatalog(context, params),
  );
  const installedEntry = references.plugins.find((entry) => entry.pluginId === pluginId);
  assert.equal(installedEntry?.icon, icon(8));
  assert.equal(installedEntry.enabled, true);

  await setLCodePluginEnabled({ ...options, plugin: pluginId, enabled: false });
  const disabled = (await listPlugins(context, params, true)).plugins.find(
    (entry) => entry.id === pluginId,
  );
  assert.equal(disabled?.enabled, false);
  assert.equal(disabled.packageIcon, icon(8));

  const sessionId = "fixture-session";
  const frozenEntry = { ...installedEntry, icon: undefined };
  const sessions = new Map([
    [sessionId, { app: { getPluginReferenceCatalog: () => ({ plugins: [frozenEntry] }) } }],
  ]);
  const sessionReferences = lcodePluginsReferenceCatalogResultSchema.parse(
    await getPluginReferenceCatalog({ ...context, sessions }, { ...params, sessionId }),
  );
  assert.equal(sessionReferences.authority, "session");
  assert.deepEqual(sessionReferences.plugins, [installedEntry]);
});
