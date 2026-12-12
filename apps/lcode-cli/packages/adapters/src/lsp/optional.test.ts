import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { optionalServers } from "./optional.js";
import { loadUserLsp } from "./public.js";

const exe = process.platform === "win32" ? ".exe" : "";
const platform =
  process.platform === "win32" ? "win" : process.platform === "darwin" ? "mac" : "linux";
const suffix = process.arch === "arm64" && platform !== "win" ? "_arm" : "";
const config = `config_${platform}${suffix}`;
const launcher = "org.eclipse.equinox.launcher_1.7.100.v20251111-0406.jar";

async function file(name: string, text = "fixture") {
  await mkdir(dirname(name), { recursive: true });
  await writeFile(name, text, { mode: 0o755 });
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode optional ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const jdk = join(root, "jdk");
  const dotnet = join(root, "dotnet");
  const env = { JAVA_HOME: jdk, DOTNET_ROOT: dotnet, PATH: "" };
  const jdt = join(root, "java", "jdtls");
  const cs = join(root, "csharp", "csharp-ls", "tools", "net10.0", "any");
  const project = join(root, "src & test");
  await file(join(project, "Test.cs"));
  await file(join(project, "Untrusted.csproj"));
  const java = async () => {
    await file(join(jdk, "bin", `java${exe}`));
    await file(join(jdk, "bin", `javac${exe}`));
    await file(join(jdk, "release"), 'JAVA_VERSION="21.0.7"\n');
    await file(join(jdt, "plugins", launcher));
    await file(join(jdt, "plugins", "org.eclipse.jdt.ls.core_1.58.0.202604151538.jar"));
    await file(join(jdt, "plugins", "org.eclipse.osgi_3.24.200.v20260413-1500.jar"));
    await file(
      join(jdt, config, "config.ini"),
      "eclipse.application=org.eclipse.jdt.ls.core.id1\n",
    );
  };
  const csharp = async () => {
    await file(join(dotnet, `dotnet${exe}`));
    await file(join(dotnet, "sdk", "10.0.405", "MSBuild.dll"));
    await file(join(dotnet, "sdk", "10.0.405", "Sdks", "Microsoft.NET.Sdk", "Sdk", "Sdk.props"));
    await file(
      join(dotnet, "shared", "Microsoft.NETCore.App", "10.0.15", "System.Private.CoreLib.dll"),
    );
    await file(join(cs, "CSharpLanguageServer.dll"));
    await file(join(cs, "CSharpLanguageServer.deps.json"), "{}");
    await file(
      join(cs, "CSharpLanguageServer.runtimeconfig.json"),
      JSON.stringify({
        runtimeOptions: {
          tfm: "net10.0",
          framework: { name: "Microsoft.NETCore.App", version: "10.0.0" },
        },
      }),
    );
    await file(
      join(cs, "BuildHost-netcore", "Microsoft.CodeAnalysis.Workspaces.MSBuild.BuildHost.dll"),
    );
  };
  return { root, env, jdk, jdt, cs, dotnet, java, csharp, project };
}

test("discovery is file-only and a damaged pack does not hide its sibling", async (t) => {
  const { root, env, java, csharp, cs, jdt } = await fixture(t);
  const ids = async () => (await optionalServers(root, env)).map((s) => s.id);
  assert.deepEqual(await ids(), []);
  await java();
  assert.deepEqual(await ids(), ["jdtls"]);
  await csharp();
  assert.deepEqual(await ids(), ["jdtls", "csharp-ls"]);
  await rm(join(jdt, config, "config.ini"));
  assert.deepEqual(await ids(), ["csharp-ls"]);
  await java();
  await rm(join(cs, "BuildHost-netcore"), { recursive: true });
  assert.deepEqual(await ids(), ["jdtls"]);
  await csharp();
  await file(join(cs, "CSharpLanguageServer.runtimeconfig.json"), "{");
  await rm(join(jdt, "plugins", launcher));
  assert.deepEqual(await ids(), []);
});

test("user pack discovery respects the target profile and an explicit list replaces all defaults", async (t) => {
  const { root, env, java, csharp, project } = await fixture(t);
  await Promise.all([java(), csharp()]);
  const packs = join(root, ".lcode", "language-servers");
  await mkdir(packs, { recursive: true });
  for (const id of ["java", "csharp"]) await rename(join(root, id), join(packs, id));
  const options = {
    env: { ...env, LCODE_DATA_BASE_DIR: root },
    configPath: join(root, "user.json"),
  };
  const lsp = { enabled: true, trustedRoots: [project] };
  await file(options.configPath, JSON.stringify({ lsp }));
  const manager = await loadUserLsp(options);
  assert.ok(manager);
  t.after(() => manager.close());
  assert.ok(manager.extensionsFor(project).includes(".cs"));
  assert.ok(manager.extensionsFor(project).includes(".java"));
  assert.deepEqual(manager.extensionsFor(root), []);
  await file(options.configPath, JSON.stringify({ lsp: { ...lsp, servers: [] } }));
  assert.equal(await loadUserLsp(options), undefined);
});

test("reject old Java, relative PATH, missing runtime, and runtime without an SDK", async (t) => {
  const { root, env, java, csharp, jdk, dotnet } = await fixture(t);
  await Promise.all([java(), csharp()]);
  assert.deepEqual(
    await optionalServers(root, { PATH: [".", "bin", "dotnet"].join(delimiter) }),
    [],
  );
  const path = [join(jdk, "bin"), dotnet].join(delimiter);
  const servers = await optionalServers(root, { JAVA_HOME: root, DOTNET_ROOT: root, PATH: path });
  assert.deepEqual(
    servers.map((s) => s.command),
    [join(jdk, "bin", `java${exe}`), join(dotnet, `dotnet${exe}`)],
  );
  await file(join(jdk, "release"), 'JAVA_VERSION="17.0.2"');
  await rm(join(dotnet, "sdk"), { recursive: true });
  assert.deepEqual(await optionalServers(root, env), []);
  await csharp();
  await rm(join(dotnet, "shared"), { recursive: true });
  assert.deepEqual(await optionalServers(root, env), []);
});

test("JDT disables builds and owns fresh data and configuration per start", async (t) => {
  const { root, env, java, project } = await fixture(t);
  await java();
  const [server] = await optionalServers(root, env);
  assert.ok(server?.prepare);
  assert.deepEqual(server.extensions, { ".java": "java" });
  assert.equal(server.reuse, false);
  assert.deepEqual(server.initializationOptions?.settings, server.settings);
  const settings = server.settings?.java as {
    autobuild: { enabled: boolean };
    import: Record<string, { enabled: boolean }>;
  };
  assert.equal(settings.autobuild.enabled, false);
  assert.equal(settings.import.maven!.enabled, false);
  assert.equal(settings.import.gradle!.enabled, false);
  const a = await server.prepare(project);
  t.after(a.cleanup);
  const b = await server.prepare(project);
  t.after(b.cleanup);
  assert.ok(a.cwd && b.cwd);
  assert.notEqual(a.cwd, b.cwd);
  for (const variable of [
    "APPDATA",
    "LOCALAPPDATA",
    "HOME",
    "USERPROFILE",
    "TMPDIR",
    "XDG_CACHE_HOME",
  ]) {
    assert.equal(a.environment?.[variable], a.cwd);
  }
  for (const flag of ["-data", "-configuration"]) {
    const index = a.args.indexOf(flag);
    assert.ok(index > 0);
    assert.notEqual(a.args[index + 1], b.args[index + 1]);
  }
  const data = a.args[a.args.indexOf("-data") + 1]!;
  await a.cleanup();
  await a.cleanup();
  await assert.rejects(readdir(dirname(data)), { code: "ENOENT" });
  await readdir(dirname(b.args[b.args.indexOf("-data") + 1]!));
});

test("C# uses a temporary SDK project without user MSBuild imports or restore", async (t) => {
  const { root, env, csharp, project } = await fixture(t);
  await csharp();
  const [server] = await optionalServers(root, env);
  assert.ok(server?.prepare);
  assert.deepEqual(server.extensions, { ".cs": "csharp" });
  assert.equal(server.reuse, false);
  assert.equal(server.environment?.DOTNET_CLI_TELEMETRY_OPTOUT, "1");
  const run = await server.prepare(project);
  t.after(run.cleanup);
  const solution = run.args[run.args.indexOf("--solution") + 1]!;
  assert.ok(solution.endsWith(".slnx"));
  const folder = dirname(solution);
  assert.equal(run.cwd, folder);
  assert.equal(run.environment?.DOTNET_CLI_HOME, folder);
  assert.match(await readFile(join(folder, "NuGet.Config"), "utf8"), /<packageSources><clear/);
  const projectFile = (await readdir(folder)).find((name) => name.endsWith(".csproj"));
  assert.ok(projectFile);
  const xml = await readFile(join(folder, projectFile), "utf8");
  assert.match(xml, /src &amp; test/);
  assert.doesNotMatch(xml, /Untrusted|<ProjectReference|<PackageReference/);
  assert.deepEqual((await readdir(project)).sort(), ["Test.cs", "Untrusted.csproj"]);
  await run.cleanup();
  await assert.rejects(readdir(folder), { code: "ENOENT" });
});
