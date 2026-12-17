import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { build } from "esbuild";
import { stageKoffiIntoBundledAgents } from "../packages/desktop/scripts/koffi-package-assets.mjs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS } from "../packages/server/src/remote/lcodeAgentOfficialPluginAssets.ts";
import { buildRemoteComponentRequiredPaths } from "./prepare-prebuilds.mjs";
import { buildLanguageServers, copyLanguageServers } from "./language-server-assets.mjs";

test("CLI, desktop and remote bundles carry pinned offline language servers and SDK", async (t) => {
  const cliRoot = resolve(import.meta.dirname, "../apps/lcode-cli/packages/cli");
  const fixture = await mkdtemp(join(tmpdir(), "lcode-language-servers-"));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const dist = join(fixture, "dist");
  const glm = join(fixture, "glm");
  await buildLanguageServers(cliRoot, dist);
  await copyLanguageServers(dist, glm);
  const root = join(glm, "packages/language-servers");
  const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
  assert.equal(manifest.target, `${process.platform}-${process.arch}`);
  assert.equal(manifest.schemaVersion, 1);
  assert.deepEqual(manifest.servers.map((s) => s.id).sort(), [
    "basedpyright",
    "bash",
    "clangd",
    "css",
    "gopls",
    "json",
    "markdown",
    "phpantom",
    "rust-analyzer",
    "tailwind",
    "toml",
    "typescript",
    "vue",
    "xml",
    "yaml",
  ]);
  for (const item of manifest.servers) assert.match(item.sha256, /^[0-9a-f]{64}$/u);
  for (const path of [
    "phpantom/phpantom_lsp",
    "rust-analyzer/rust-analyzer",
    "gopls/gopls",
    "clangd/bin/clangd",
  ]) {
    assert.ok(
      (await stat(join(root, path + (process.platform === "win32" ? ".exe" : "")))).isFile(),
    );
    assert.ok(buildRemoteComponentRequiredPaths("language-servers", "linux-arm64").includes(path));
    assert.ok(
      !buildRemoteComponentRequiredPaths("glm", "linux-arm64").some((entry) =>
        entry.includes("language-servers"),
      ),
    );
  }
  const { dependencies } = JSON.parse(await readFile(join(cliRoot, "package.json"), "utf8"));
  for (const name of ["typescript-language-server", "typescript", "basedpyright"]) {
    const metadata = JSON.parse(await readFile(join(root, name, "package.json"), "utf8"));
    assert.equal(metadata.version, name === "typescript" ? "6.0.3" : dependencies[name]);
    await assert.rejects(stat(join(root, name, "node_modules")), { code: "ENOENT" });
  }
  const required = buildRemoteComponentRequiredPaths("language-servers", "linux-x64");
  for (const file of [
    "manifest.json",
    "vue/lib/server.cjs",
    "yaml/lib/server.cjs",
    "xml/lib/server.cjs",
    ...["json", "css", "toml", "tailwind", "markdown", "bash"].flatMap((id) => [
      id + "/lib/server.cjs",
      id + "/LICENSES.txt",
    ]),
    "typescript-language-server/lib/cli.mjs",
    "typescript/lib/tsserver.js",
    "basedpyright/langserver.index.js",
  ]) {
    assert.ok((await stat(join(root, file))).isFile());
    assert.ok(required.includes(file));
    assert.ok(
      REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS.includes(`language-servers/${file}`),
    );
  }
  assert.ok(
    (await stat(join(root, "basedpyright/dist/typeshed-fallback/stdlib/builtins.pyi"))).isFile(),
  );
  assert.ok((await stat(join(root, "typescript/lib/lib.es5.d.ts"))).isFile());
  await checkBundledDiscovery(cliRoot, glm, fixture);
  await writeFile(join(glm, "packages/language-servers/vue/lib/server.cjs"), "damaged entry");
  await assert.rejects(
    copyLanguageServers(glm, join(fixture, "damaged")),
    /Invalid language server asset vue/u,
  );
  await rm(join(dist, "packages/language-servers/typescript/lib/tsserver.js"));
  await assert.rejects(copyLanguageServers(dist, glm), /tsserver\.js/u);
});

async function checkBundledDiscovery(cliRoot, glm, cwd) {
  const adapterRoot = resolve(cliRoot, "../adapters");
  await stageKoffiIntoBundledAgents({
    koffiPackageRoot: adapterRoot,
    glmDir: glm,
    targetPlatform: { os: process.platform, arch: process.arch },
  });
  const configPath = join(cwd, "user.json");
  await writeFile(configPath, JSON.stringify({ lsp: { enabled: true, trustedRoots: [cwd] } }));
  await writeFile(join(cwd, "package.json"), '{"scripts":42}');
  await writeFile(join(cwd, "style.css"), '@import "tailwindcss";');
  await writeFile(join(cwd, "view.html"), '<div class="flex"></div>');
  await writeFile(join(cwd, "hello.ts"), "const hello = 1;");
  await writeFile(join(cwd, "hello.py"), "hello = 1");
  await writeFile(join(cwd, "hello.yaml"), "hello: world\n");
  await writeFile(join(cwd, "hello.xml"), "<hello>world</hello>\n");
  const outfile = join(glm, "lcode.cjs");
  await build({
    stdin: {
      contents: `import assert from 'node:assert/strict';
import { loadUserLsp } from './src/lsp/discovery.ts';
(async () => {
  const manager = await loadUserLsp({configPath: process.argv[2]});
  assert.ok(manager);
  try {
    const base={workspaceRoot:process.cwd(),position:{line:0,character:0}};
    const issue=await manager.query({...base,operation:"diagnostics",filePath:"package.json"});
    assert.ok(issue.diagnostics?.length);
    const tw=await manager.query({...base,position:{line:0,character:13},operation:"hover",filePath:"view.html",query:"tailwind"});
    assert.ok(tw.hover?.text.includes("display: flex"));
    for (const [filePath, character] of [['hello.ts', 6], ['hello.py', 0], ['hello.yaml', 1], ['hello.xml', 2]]) {
      const result = await manager.query({operation:'hover', workspaceRoot:process.cwd(), filePath, position:{line:0,character}});
      assert.match(result.hover.text, /hello/);
    }
  } finally { await manager.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });`,
      resolveDir: adapterRoot,
      loader: "ts",
    },
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["koffi"],
    logLevel: "silent",
  });
  const electron = createRequire(new URL("../packages/desktop/package.json", import.meta.url))(
    "electron",
  );
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  delete env.NODE_PATH;
  for (const runtime of [process.execPath, electron]) {
    await promisify(execFile)(runtime, [outfile, configPath], {
      cwd,
      env,
      windowsHide: true,
      timeout: 30000,
    });
  }
}
