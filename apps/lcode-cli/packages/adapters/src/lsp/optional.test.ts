import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { prepareSyntheticEclipseWorkspace } from "./java-eclipse-fallback.js";
import { optionalServers } from "./optional.js";
import { createLiveUserLsp, inspectUserLsp, loadUserLsp } from "./public.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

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

test("status separates pack integrity from SDK versions and live switches only filter automatic discovery", async (t) => {
  const { root, env, java, csharp, project, jdk, dotnet } = await fixture(t);
  const profile = { ...env, LCODE_DATA_BASE_DIR: root };
  const packs = join(root, ".lcode", "language-servers");
  const configPath = join(root, ".lcode", "cli", "config.json");
  const live = createLiveUserLsp({ env: profile });
  t.after(() => live.close());
  const save = async (disabledServers: string[], enabled = true) => {
    const lsp = { enabled, trustedRoots: [project], disabledServers };
    await file(configPath, JSON.stringify({ lsp }));
    await live.refresh();
  };
  const status = async () => {
    const { servers } = await inspectUserLsp(project, profile);
    assert.doesNotMatch(JSON.stringify(servers), /command|args|lcode optional|JAVA_HOME|DOTNET/);
    return servers.filter(({ id }) => id === "jdtls" || id === "csharp-ls");
  };
  assert.deepEqual(
    (await status()).map((s) => s.packInstalled),
    [false, false],
  );
  await Promise.all([java(), csharp()]);
  await file(join(jdk, "release"), 'JAVA_VERSION="21.0.7+6-LTS"');
  await file(join(dotnet, "sdk", "10.0.500", "MSBuild.dll"));
  await file(join(dotnet, "sdk", "10.0.99", "MSBuild.dll"));
  await file(join(dotnet, "sdk", "10.0.99", "Sdks", "Microsoft.NET.Sdk", "Sdk", "Sdk.props"));
  await save(["jdtls"]);
  const absent = await status();
  assert.deepEqual(
    absent.map((s) => s.sdkVersion),
    ["21.0.7", "10.0.405"],
  );
  assert.ok(absent.every((s) => !s.packInstalled && s.status === "missing"));
  assert.equal(absent[0]?.switchedOff, true);
  await mkdir(packs, { recursive: true });
  for (const id of ["java", "csharp"]) await rename(join(root, id), join(packs, id));
  await save(["csharp-ls"]);
  const installed = await status();
  assert.ok(installed.every((s) => s.packInstalled));
  assert.deepEqual(
    installed.map((s) => s.status),
    ["available", "disabled"],
  );
  assert.ok(live.extensionsFor(project).includes(".java"));
  assert.ok(!live.extensionsFor(project).includes(".cs"));
  await save(["jdtls"]);
  assert.ok(!live.extensionsFor(project).includes(".java"));
  assert.ok(live.extensionsFor(project).includes(".cs"));
  await save([], false);
  assert.ok((await status()).every((s) => !s.switchedOff && s.status === "disabled"));
  await file(join(jdk, "release"), 'JAVA_VERSION="17.0.2"');
  await rm(join(dotnet, "shared"), { recursive: true });
  await save([]);
  const unsupported = await status();
  assert.ok(unsupported.every((s) => s.packInstalled && s.status === "missing"));
  assert.ok(unsupported.every((s) => !("sdkVersion" in s)));
  await save(["jdtls"]);
  assert.equal((await status())[0]?.status, "disabled");
  await rm(join(packs, "java", "jdtls", config, "config.ini"));
  const damaged = await status();
  assert.deepEqual(
    damaged.map((s) => s.packInstalled),
    [false, true],
  );
  assert.equal(damaged[0]?.status, "missing");
});

test("malformed SDK versions cannot break the status of other languages", async (t) => {
  const { root, env, project, java, csharp, jdk, dotnet } = await fixture(t);
  await Promise.all([java(), csharp()]);
  const invalid = "9".repeat(65);
  await file(join(jdk, "release"), `JAVA_VERSION="21.${invalid}"`);
  await file(join(dotnet, "sdk", `10.0.${invalid}`, "MSBuild.dll"));
  await file(
    join(dotnet, "sdk", `10.0.${invalid}`, "Sdks", "Microsoft.NET.Sdk", "Sdk", "Sdk.props"),
  );
  const { servers } = await inspectUserLsp(project, { ...env, LCODE_DATA_BASE_DIR: root });
  assert.equal(servers.find((s) => s.id === "jdtls")?.sdkVersion, undefined);
  assert.equal(servers.find((s) => s.id === "csharp-ls")?.sdkVersion, "10.0.405");
});

test("profile runtimes are fallback only, with macOS bundle and flat JDK layouts", async (t) => {
  const { root, env, jdk, dotnet, java, csharp } = await fixture(t);
  await Promise.all([java(), csharp()]);
  const runtimes = join(root, "runtimes");
  const privateJdk = join(runtimes, "jdk");
  const privateDotnet = join(runtimes, "dotnet");
  await mkdir(runtimes);
  await rename(jdk, privateJdk);
  await rename(dotnet, privateDotnet);
  const homes = async (vars = env) =>
    (await optionalServers(root, vars)).map(
      (s) => s.environment?.JAVA_HOME ?? s.environment?.DOTNET_ROOT,
    );
  assert.deepEqual(await homes(), [privateJdk, privateDotnet]);
  await Promise.all([java(), csharp()]);
  assert.deepEqual(await homes(), [jdk, dotnet]);
  const path = [join(jdk, "bin"), dotnet].join(delimiter);
  assert.deepEqual(await homes({ JAVA_HOME: root, DOTNET_ROOT: root, PATH: path }), [jdk, dotnet]);
  await file(join(jdk, "release"), 'JAVA_VERSION="17"');
  await rm(join(dotnet, "sdk"), { recursive: true });
  assert.deepEqual(await homes(), [privateJdk, privateDotnet]);
  if (process.platform === "darwin") {
    const bundle = join(privateJdk, "Contents", "Home");
    await mkdir(bundle, { recursive: true });
    for (const part of ["bin", "release"]) await rename(join(privateJdk, part), join(bundle, part));
    assert.deepEqual(await homes(), [bundle, privateDotnet]);
  }
});

test("auto-discovers user-profile .jdks and .dotnet before managed runtimes and reports sdkSource", async (t) => {
  const { root, project, java, csharp, jdk, dotnet } = await fixture(t);
  await Promise.all([java(), csharp()]);
  const packs = join(root, ".lcode", "language-servers");
  const runtimes = join(packs, "runtimes");
  await mkdir(runtimes, { recursive: true });
  for (const id of ["java", "csharp"]) await rename(join(root, id), join(packs, id));
  await rename(jdk, join(runtimes, "jdk"));
  await rename(dotnet, join(runtimes, "dotnet"));

  const home = join(root, "user-home");
  const check = async () => {
    const { servers } = await inspectUserLsp(project, {
      LCODE_DATA_BASE_DIR: root,
      USERPROFILE: home,
      HOME: home,
      PATH: "",
    });
    return servers
      .filter((s) => s.id === "jdtls" || s.id === "csharp-ls")
      .map((s) => [s.id, s.sdkVersion, s.sdkSource]);
  };
  assert.deepEqual(await check(), [
    ["jdtls", "21.0.7", "managed"],
    ["csharp-ls", "10.0.405", "managed"],
  ]);

  const userJdk = join(home, ".jdks", "temurin-25.0.5");
  await file(join(userJdk, "bin", `java${exe}`));
  await file(join(userJdk, "bin", `javac${exe}`));
  await file(join(userJdk, "release"), 'JAVA_VERSION="25.0.5"\n');
  const userDotnet = join(home, ".dotnet");
  await file(join(userDotnet, `dotnet${exe}`));
  await file(join(userDotnet, "sdk", "10.0.499", "MSBuild.dll"));
  await file(join(userDotnet, "sdk", "10.0.499", "Sdks", "Microsoft.NET.Sdk", "Sdk", "Sdk.props"));
  await file(
    join(userDotnet, "shared", "Microsoft.NETCore.App", "10.0.16", "System.Private.CoreLib.dll"),
  );
  assert.deepEqual(await check(), [
    ["jdtls", "25.0.5", "system"],
    ["csharp-ls", "10.0.499", "system"],
  ]);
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

test("JDT enables offline Maven import, discovers Maven settings, and persists locked -data cache", async (t) => {
  const { root, env, java, project } = await fixture(t);
  await java();
  const mavenHome = join(root, "maven-home");
  const globalSettings = join(mavenHome, "mvn", "conf", "settings.xml");
  const userHome = join(root, "user-home");
  const m2Repo = join(userHome, ".m2", "repository");
  await mkdir(m2Repo, { recursive: true });
  await file(globalSettings, "<settings><offline>true</offline></settings>");
  const [server] = await optionalServers(root, {
    ...env,
    MAVEN_HOME: mavenHome,
    USERPROFILE: userHome,
    HOME: userHome,
  });
  assert.ok(server?.prepare);
  assert.deepEqual(server.extensions, { ".java": "java" });
  assert.equal(server.projectRootMode, "java");
  assert.equal(server.waitForJava, true);
  assert.equal(server.reuse, supportsRecursiveWatch());
  assert.equal(server.watchMode, supportsRecursiveWatch() ? "didChangeWatchedFiles" : undefined);
  const settings = server.settings?.java as {
    autobuild: { enabled: boolean };
    signatureHelp: { enabled: boolean };
    import: Record<string, { enabled: boolean; offline?: { enabled: boolean } }>;
    configuration: { updateBuildConfiguration: string };
  };
  assert.equal(settings.autobuild.enabled, true);
  assert.equal(settings.signatureHelp.enabled, true);
  assert.equal(settings.import.maven!.enabled, true);
  assert.equal(settings.import.maven!.offline?.enabled, true);
  assert.equal(settings.import.gradle!.enabled, false);
  assert.equal(settings.configuration.updateBuildConfiguration, "automatic");
  const a = await server.prepare(project);
  t.after(a.cleanup);
  const b = await server.prepare(project);
  t.after(b.cleanup);
  assert.ok(a.cwd && b.cwd);
  assert.notEqual(a.cwd, b.cwd);
  const preparedMaven = (
    a.settings?.java as
      | {
          configuration: { maven: { userSettings?: string; globalSettings?: string } };
        }
      | undefined
  )?.configuration.maven;
  assert.ok(preparedMaven?.globalSettings?.endsWith(join("mvn", "conf", "settings.xml")));
  assert.equal(preparedMaven?.userSettings, join(a.cwd, "m2-settings.xml"));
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
  const dataA = a.args[a.args.indexOf("-data") + 1]!;
  const configA = a.args[a.args.indexOf("-configuration") + 1]!;
  const dataB = b.args[b.args.indexOf("-data") + 1]!;
  await a.cleanup();
  await a.cleanup();
  await assert.rejects(readdir(dirname(configA)), { code: "ENOENT" });
  await readdir(dataA);
  await b.cleanup();
  await assert.rejects(readdir(dirname(dataB)), { code: "ENOENT" });
  const c = await server.prepare(project);
  t.after(c.cleanup);
  assert.equal(c.args[c.args.indexOf("-data") + 1], dataA);
});

test("JDT separates cache by workspace identity, fallback root and remote session", async (t) => {
  const { root, env, java, project } = await fixture(t);
  await java();
  const [server] = await optionalServers(root, env);
  assert.ok(server?.prepare);
  const prepare = server.prepare;
  const path = async (identity: string, remoteSessionId: string, sourceRoot = project) => {
    const launch = await prepare(project, sourceRoot, {
      workspaceIdentity: identity,
      remoteSessionId,
    });
    await launch.cleanup();
    return launch.args[launch.args.indexOf("-data") + 1];
  };
  const first = await path("a", "one");
  assert.equal(await path(" a ", "one"), first);
  assert.notEqual(await path("b", "one"), first);
  assert.notEqual(await path("a", "two"), first);
  assert.notEqual(await path("", "one"), await path("", "one", root));
});

test("JDT never takes over another owner's lock based on a stale PID", async (t) => {
  const { root, env, java, project } = await fixture(t);
  await java();
  const [server] = await optionalServers(root, env);
  assert.ok(server?.prepare);
  const first = await server.prepare(project);
  const data = first.args[first.args.indexOf("-data") + 1]!;
  await first.cleanup();
  const lock = join(dirname(data), ".lcode.lock");
  const marker = JSON.stringify({ pid: 0, token: "fixture" });
  await writeFile(lock, marker, { flag: "wx" });
  const second = await server.prepare(project);
  t.after(second.cleanup);
  assert.equal(second.args[second.args.indexOf("-data") + 1], join(second.cwd!, "data"));
  assert.equal(await readFile(lock, "utf8"), marker);
});

for (const source of [
  "src",
  "target/generated-sources/annotations",
  "build/generated/sources/annotationProcessor/java/main",
]) {
  test(`synthetic Java workspace rejects external ${source} links`, async (t) => {
    const { root, project } = await fixture(t);
    await file(join(project, "pom.xml"), "<project/>");
    const outside = join(root, "external");
    await mkdir(outside);
    const link = join(project, source);
    await mkdir(dirname(link), { recursive: true });
    await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(
      prepareSyntheticEclipseWorkspace({
        serverRoot: project,
        projectDir: join(root, "generated"),
      }),
      { code: "EACCES" },
    );
  });
}

test("C# uses a temporary SDK project without user MSBuild imports or restore", async (t) => {
  const { root, env, csharp, project } = await fixture(t);
  await csharp();
  const [server] = await optionalServers(root, env);
  assert.ok(server?.prepare);
  assert.deepEqual(server.extensions, { ".cs": "csharp" });
  assert.equal(server.reuse, supportsRecursiveWatch());
  assert.equal(server.watchMode, supportsRecursiveWatch() ? "didChangeWatchedFiles" : undefined);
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
