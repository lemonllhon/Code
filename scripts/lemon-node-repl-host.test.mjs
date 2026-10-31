import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { build } from "esbuild";
import {
  canonicalizeLCodePluginId,
  lcodePluginIdAliases,
} from "../packages/shared/src/plugin-identity.ts";
import { NODE_REPL_SERVER_VERSION } from "../apps/lcode-cli/packages/contracts/src/tools/node-repl.ts";
import {
  resolveLCodePlugins,
  getLCodePluginsOverview,
} from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import { resolveBuiltInNodeReplMcpServers } from "../apps/lcode-cli/packages/bootstrap/src/app/built-in-node-repl.ts";
import { OFFICIAL_PLUGIN_DEFINITIONS } from "../apps/lcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts";

const current = "node-repl-host@lcode-plugins-official";
const pluginRoot = resolve(import.meta.dirname, "../apps/lcode-cli/packages/node-repl-host");

test("Lemon 共用宿主发布版本、维护者和 MCP server version 一致", async () => {
  const pkg = JSON.parse(await readFile(join(pluginRoot, "package.json"), "utf8"));
  const manifest = JSON.parse(
    await readFile(join(pluginRoot, ".lcode-plugin/plugin.json"), "utf8"),
  );
  assert.equal(pkg.version, "0.1.0");
  assert.equal(pkg.author, "Lemon");
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(manifest.author, { name: "Lemon" });
  assert.equal(NODE_REPL_SERVER_VERSION, pkg.version);
  const definition = OFFICIAL_PLUGIN_DEFINITIONS.find(({ name }) => name === "node-repl-host");
  assert.equal(definition.version, pkg.version);
  assert.equal(definition.listing, undefined);
  for (const file of [
    "NOTICE.md",
    "LICENSE",
    "dist/mcp/server.js",
    "dist/mcp/executor.js",
    "dist/mcp/executor-worker.js",
  ]) {
    assert.equal(definition.requiredSeedPaths.includes(file), true);
    await access(join(pluginRoot, file));
  }
  assert.equal(canonicalizeLCodePluginId("node-repl-host@zcode-plugins-official"), current);
  assert.deepEqual(lcodePluginIdAliases(current), [
    current,
    "node-repl-host@zcode-plugins-official",
  ]);
});

test("浏览器和电脑控制使用同一个 Lemon 宿主，不额外展示宿主插件", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lemon-host-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const userConfigPath = join(root, "config.json");
  await writeFile(
    userConfigPath,
    JSON.stringify({
      plugins: { enabledPlugins: { "computer-use@lcode-plugins-official": true } },
    }),
  );
  const options = {
    env: {},
    userConfigPath,
    workingDirectory: root,
    pluginStorageRoot: join(root, "plugins"),
  };
  const outcome = resolveLCodePlugins(options);
  const host = outcome.plugins.find(({ id }) => id === current);
  assert.equal(host.version, "0.1.0");
  const servers = resolveBuiltInNodeReplMcpServers({
    pluginOutcome: outcome,
    workingDirectory: root,
  });
  assert.deepEqual(Object.keys(servers), ["node_repl"]);
  assert.match(servers.node_repl.env.LCODE_PLUGIN_ROOT, /browser-use[\\/]0\.1\.0$/);
  assert.match(servers.node_repl.env.LCODE_CUA_PLUGIN_ROOT, /computer-use[\\/]0\.1\.0$/);
  assert.ok(
    servers.node_repl.args.some((arg) => arg === join(host.rootPath, "dist/mcp/server.js")),
  );
  const overview = getLCodePluginsOverview(options);
  const storeModule = join(root, "store.cjs");
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `export {buildStoreItems} from ${JSON.stringify(resolve(import.meta.dirname, "../packages/ui/src/settings/pluginStoreListing.ts"))}; export {selectPluginsForScope} from ${JSON.stringify(resolve(import.meta.dirname, "../packages/ui/src/settings/pluginCapabilityProjection.ts"))};`,
    },
    tsconfig: resolve(import.meta.dirname, "../packages/ui/tsconfig.json"),
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: storeModule,
  });
  const { buildStoreItems, selectPluginsForScope } = createRequire(import.meta.url)(storeModule);
  const scoped = selectPluginsForScope(
    [...outcome.plugins, { ...host, id: "node-repl-host@personal" }],
    [],
    "user",
  );
  assert.equal(
    scoped.some(({ id }) => id === current),
    false,
  );
  assert.equal(
    scoped.some(({ id }) => id === "node-repl-host@personal"),
    true,
  );
  const items = buildStoreItems({
    ...overview,
    plugins: outcome.plugins,
    marketplaceAvailabilityKnown: true,
  });
  assert.equal(
    items.some(({ id }) => id === current),
    false,
  );
  assert.equal(
    items.some(({ id }) => id === "browser-use@lcode-plugins-official"),
    true,
  );
});
