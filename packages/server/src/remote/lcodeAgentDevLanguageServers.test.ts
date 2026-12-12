import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { REMOTE_BASE } from "./deployShared.js";
import { deployLCodeAgentRuntime } from "./lcodeAgentDeploy.js";
import { REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS } from "./lcodeAgentOfficialPluginAssets.js";
import { PROJECT_NATIVE_AGENT_MARKERS } from "./remoteBundleCapabilityCheck.js";
import { LocalFixtureRemoteBackend, miseTestLoggers } from "./remoteMiseDeploy.fixture.js";

const programs = [
  "phpantom/phpantom_lsp",
  "rust-analyzer/rust-analyzer",
  "gopls/gopls",
  "clangd/bin/clangd",
];
const target = "linux-arm64";
const portable = REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS.filter((path) =>
  path.startsWith("language-servers/"),
).map((path) => path.slice("language-servers/".length));

async function file(path: string, text: string, mode = 0o644) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { mode });
}

async function languageServers(root: string, platform: string, label: string) {
  for (const member of [
    ...portable,
    "vue/lib/server.cjs",
    ...programs,
    "clangd/lib/clang/23/include/stddef.h",
  ]) {
    await file(join(root, member), label);
  }
  await file(join(root, "manifest.json"), JSON.stringify({ schemaVersion: 1, target: platform }));
}

async function fixture(t: TestContext) {
  const repo = await mkdtemp(join(tmpdir(), "lcode-dev-lsp-"));
  const previous = process.cwd();
  const env = process.env;
  t.after(async () => {
    process.chdir(previous);
    process.env = env;
    await rm(repo, { recursive: true, force: true });
  });
  process.env = { ...env, LCODE_RUNTIME_ENV: "development", LCODE_REMOTE_DEV_AGENT_BUNDLE: "1" };
  process.chdir(repo);
  await file(join(repo, "package.json"), JSON.stringify({ version: "7.2.1" }));
  const cli = join(repo, "apps/lcode-cli");
  const dist = join(cli, "packages/cli/dist");
  await file(join(dist, "lcode.cjs"), PROJECT_NATIVE_AGENT_MARKERS.join("\n"));
  for (const member of REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS) {
    if (member.startsWith("language-servers/")) continue;
    await file(
      join(cli, member.startsWith("node-repl-host/") ? "packages" : "plugins", member),
      "plugin",
    );
  }
  const backend = new LocalFixtureRemoteBackend(join(repo, "home"), {
    platform: "linux",
    arch: "arm64",
  });
  await file(backend.localPath(`${REMOTE_BASE}/node`), '#!/bin/sh\nexec node "$@"\n', 0o755);
  const deploy = () =>
    deployLCodeAgentRuntime(
      backend,
      backend.environment,
      {
        platformArch: target,
        installer: {
          mode: "remote-download",
          async installFile() {
            assert.fail("unexpected release install");
          },
          async installDirectory() {
            assert.fail("unexpected release install");
          },
        },
      },
      miseTestLoggers,
    );
  const release = (version = "7.2.1") =>
    join(
      repo,
      "packages/desktop/mock-cdn/releases",
      version,
      "glm",
      target,
      "packages/language-servers",
    );
  const provider = backend.localPath(`${REMOTE_BASE}/agents/glm`);
  const remote = join(provider, "packages/language-servers");
  const local = join(dist, "packages/language-servers");
  const version = () => readFile(join(provider, ".dev-version"), "utf8");
  return { backend, deploy, local, release, remote, version };
}

test("development uses the same-version target prebuild and repairs executable modes before publishing", async (t) => {
  const { backend, deploy, local, release, remote, version } = await fixture(t);
  await languageServers(local, target, "local");
  await languageServers(release(), target, "prebuilt");
  await deploy();
  for (const member of [
    ...programs,
    "clangd/lib/clang/23/include/stddef.h",
    "typescript/lib/tsserver.js",
  ]) {
    assert.equal(await readFile(join(remote, member), "utf8"), "prebuilt");
  }
  const extract = backend.commands.find((command) => command.includes("tar -xzf"));
  assert.ok(extract);
  for (const program of programs) {
    assert.ok(extract.split("\n").some((line) => line.includes("chmod") && line.includes(program)));
    if (process.platform !== "win32") assert.ok((await stat(join(remote, program))).mode & 0o100);
  }
  const before = await version();
  await file(join(release(), "gopls/gopls"), "updated");
  await deploy();
  assert.notEqual(await version(), before);
  assert.equal(await readFile(join(remote, "gopls/gopls"), "utf8"), "updated");
});

test("development ignores stale releases, reuses matching dist and removes native files on cross-target fallback", async (t) => {
  const { backend, deploy, local, release, remote, version } = await fixture(t);
  await languageServers(release("7.2.0"), target, "stale");
  await languageServers(release(), "linux-x64", "wrong cpu");
  await languageServers(local, target, "matching");
  await deploy();
  for (const member of programs)
    assert.equal(await readFile(join(remote, member), "utf8"), "matching");

  await languageServers(local, "win32-x64", "portable");
  await file(join(local, "phpantom/phpantom_lsp.exe"), "windows only");
  await deploy();
  for (const member of programs)
    await assert.rejects(stat(join(remote, member.split("/")[0]!)), { code: "ENOENT" });
  for (const member of [...portable, "vue/lib/server.cjs", "manifest.json"]) {
    assert.deepEqual(await readFile(join(remote, member)), await readFile(join(local, member)));
  }
  const before = await version();
  const uploads = backend.uploads.length;
  await file(join(local, "phpantom/phpantom_lsp.exe"), "ignored");
  await deploy();
  assert.equal(backend.uploads.length, uploads);
  assert.equal(await version(), before);
  await file(join(local, "vue/lib/server.cjs"), "new portable file");
  await deploy();
  assert.notEqual(await version(), before);
  assert.equal(await readFile(join(remote, "vue/lib/server.cjs"), "utf8"), "new portable file");
});

test("an incomplete prebuild falls back to dist; missing portable assets stop deployment", async (t) => {
  const { deploy, local, release, remote } = await fixture(t);
  await languageServers(release(), target, "incomplete");
  await rm(join(release(), "typescript/lib/tsserver.js"));
  await languageServers(local, target, "local");
  await deploy();
  assert.equal(await readFile(join(remote, "gopls/gopls"), "utf8"), "local");
  await rm(join(local, "typescript/lib/tsserver.js"));
  await assert.rejects(deploy(), /tsserver\.js/u);
});

test("matching dist keeps available native servers independently, but not with an unreadable target", async (t) => {
  const { deploy, local, release, remote } = await fixture(t);
  await languageServers(release(), target, "incomplete");
  await rm(join(release(), "gopls/gopls"));
  await languageServers(local, target, "local");
  await rm(join(local, "clangd/bin/clangd"));
  await deploy();
  assert.equal(await readFile(join(remote, "gopls/gopls"), "utf8"), "local");
  await assert.rejects(stat(join(remote, "clangd")), { code: "ENOENT" });

  await file(join(local, "manifest.json"), "{");
  await deploy();
  await assert.rejects(stat(join(remote, "gopls")), { code: "ENOENT" });
  assert.equal(await readFile(join(remote, "vue/lib/server.cjs"), "utf8"), "local");
});
