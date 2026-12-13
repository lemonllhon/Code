import { constants } from "node:fs";
import {
  access,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import type { LspOptionalId } from "@lcode/shared";
import { probeDartServer } from "./dart.js";
import type { InstalledLspServer } from "./server.js";

const exe = process.platform === "win32" ? ".exe" : "";
const minJava = 21;
// 在候选筛选时排除超长版本号，避免一份损坏的元数据使整个状态快照校验失败。
const maxSdkVersionLength = 64;

interface Runtime {
  command: string;
  base: string;
  version: string;
}

async function file(path: string) {
  const info = await stat(path);
  if (!info.isFile() || !info.size) throw new Error("Incomplete language server or SDK");
}

function variable(env: NodeJS.ProcessEnv, key: string) {
  const name =
    process.platform === "win32" ? Object.keys(env).find((k) => k.toUpperCase() === key) : key;
  return name ? env[name] : undefined;
}

// 发现阶段只看安装元数据；不能用 java -version 或 dotnet --info 预热子进程。
async function runtime(
  root: string,
  env: NodeJS.ProcessEnv,
  name: "java" | "dotnet",
  sdkVersion: (home: string) => Promise<string | undefined>,
): Promise<Runtime | undefined> {
  const java = name === "java";
  const home = variable(env, java ? "JAVA_HOME" : "DOTNET_ROOT");
  const dirs = (variable(env, "PATH") ?? "").split(delimiter);
  if (home) dirs.unshift(java ? join(home, "bin") : home);
  if (java && process.platform === "darwin" && dirs.includes("/usr/bin")) {
    const jdks = "/Library/Java/JavaVirtualMachines";
    for (const jdk of await readdir(jdks).catch(() => []))
      dirs.push(join(jdks, jdk, "Contents", "Home", "bin"));
  }
  const fallback = join(root, "runtimes", java ? "jdk" : "dotnet");
  if (java && process.platform === "darwin") dirs.push(join(fallback, "Contents", "Home", "bin"));
  dirs.push(java ? join(fallback, "bin") : fallback);
  for (const dir of new Set(dirs.filter(isAbsolute))) {
    try {
      const command = await realpath(join(dir, name + exe));
      const base = java ? dirname(dirname(command)) : dirname(command);
      await file(command);
      await access(command, constants.X_OK);
      const version = await sdkVersion(base);
      if (version) return { command, base, version };
    } catch {
      // 用户首选位置可能指向旧版或仅有 Runtime，继续检查其余绝对路径。
    }
  }
  return undefined;
}

async function temporary(build: (dir: string) => Promise<string[]>) {
  const cwd = await mkdtemp(join(tmpdir(), "lcode-lsp-"));
  const cleanup = () => rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  try {
    return {
      cwd,
      args: await build(cwd),
      environment: {
        HOME: cwd,
        USERPROFILE: cwd,
        APPDATA: cwd,
        LOCALAPPDATA: cwd,
        XDG_CACHE_HOME: cwd,
        DOTNET_CLI_HOME: cwd,
        TMPDIR: cwd,
        TEMP: cwd,
        TMP: cwd,
      },
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function javaVersion(base: string) {
  await file(join(base, "bin", `javac${exe}`));
  const release = await readFile(join(base, "release"), "utf8");
  const version = /^JAVA_VERSION="(\d+(?:\.\d+){0,3})(?:[-+][^"\r\n]+)?"/m.exec(release)?.[1];
  if (version && version.length <= maxSdkVersionLength && Number(version.split(".")[0]) >= minJava)
    return version;
  return undefined;
}

async function findPluginJar(plugins: string, entries: readonly string[], prefix: string) {
  const candidates = entries
    .filter((name) => name.startsWith(prefix) && name.endsWith(".jar"))
    .sort()
    .reverse();
  for (const name of candidates) {
    try {
      await file(join(plugins, name));
      return name;
    } catch {
      continue;
    }
  }
  throw new Error(`Missing required JDT LS plugin: ${prefix}`);
}

async function javaPack(dir: string) {
  const platform =
    process.platform === "win32" ? "win" : process.platform === "darwin" ? "mac" : "linux";
  const suffix = process.arch === "arm64" && platform !== "win" ? "_arm" : "";
  const config = join(dir, `config_${platform}${suffix}`);
  const plugins = join(dir, "plugins");
  const entries = await readdir(plugins);
  const [launcherJar] = await Promise.all([
    findPluginJar(plugins, entries, "org.eclipse.equinox.launcher_"),
    findPluginJar(plugins, entries, "org.eclipse.jdt.ls.core_"),
    findPluginJar(plugins, entries, "org.eclipse.osgi_"),
  ]);
  const ini = await readFile(join(config, "config.ini"), "utf8");
  if (!ini.includes("eclipse.application=org.eclipse.jdt.ls.core.id1")) return;
  return (jdk: Runtime) => javaServer(jdk, config, plugins, launcherJar);
}

function javaServer(
  jdk: Runtime,
  config: string,
  plugins: string,
  launcherJar: string,
): InstalledLspServer {
  const settings = {
    java: {
      autobuild: { enabled: false },
      import: {
        gradle: { enabled: false, wrapper: { enabled: false }, offline: { enabled: true } },
        maven: { enabled: false, offline: { enabled: true } },
      },
      maven: { downloadSources: false },
      eclipse: { downloadSources: false },
      telemetry: { enabled: false },
      configuration: { updateBuildConfiguration: "disabled" },
    },
  };
  return {
    id: "jdtls",
    command: jdk.command,
    args: [],
    extensions: { ".java": "java" },
    heavy: true,
    reuse: false,
    settings,
    environment: { JAVA_HOME: jdk.base },
    initializationOptions: { settings },
    prepare: () =>
      temporary(async (cwd) => [
        "-Declipse.application=org.eclipse.jdt.ls.core.id1",
        "-Declipse.product=org.eclipse.jdt.ls.core.product",
        "-Dosgi.bundles.defaultStartLevel=4",
        `-Dosgi.sharedConfiguration.area=${config}`,
        "-Dosgi.sharedConfiguration.area.readOnly=true",
        "-Dosgi.configuration.cascaded=true",
        `-Duser.home=${cwd}`,
        `-Djava.io.tmpdir=${cwd}`,
        "-Xmx768m",
        "--add-modules=ALL-SYSTEM",
        "--add-opens=java.base/java.util=ALL-UNNAMED",
        "--add-opens=java.base/java.lang=ALL-UNNAMED",
        "-jar",
        join(plugins, launcherJar),
        "-configuration",
        join(cwd, "configuration"),
        "-data",
        join(cwd, "data"),
      ]),
  };
}

async function dotnet10(base: string) {
  let sdkVersion: string | undefined;
  for (const [folder, files] of [
    ["sdk", ["MSBuild.dll", "Sdks/Microsoft.NET.Sdk/Sdk/Sdk.props"]],
    ["shared/Microsoft.NETCore.App", ["System.Private.CoreLib.dll"]],
  ] as const) {
    const dir = join(base, folder);
    const versions = (await readdir(dir))
      .filter((name) => name.length <= maxSdkVersionLength && /^10\.0\.\d+$/.test(name))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    const checks = await Promise.allSettled(
      versions.map((version) => Promise.all(files.map((part) => file(join(dir, version, part))))),
    );
    const version = versions[checks.findIndex((check) => check.status === "fulfilled")];
    if (!version) return;
    if (folder === "sdk") sdkVersion = version;
  }
  return sdkVersion;
}

async function inferCSharpTfm(sdkBase: string, workspaceRoot: string) {
  const installedRefMajors = new Set(
    (await readdir(join(sdkBase, "packs", "Microsoft.NETCore.App.Ref")).catch(() => []))
      .map((name) => /^(\d+)\.0\./.exec(name)?.[1])
      .filter((major): major is string => Boolean(major)),
  );
  const dirs = [workspaceRoot];
  const top = await readdir(workspaceRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of top) {
    if (entry.isDirectory() && !entry.name.startsWith(".") && dirs.length < 16)
      dirs.push(join(workspaceRoot, entry.name));
  }
  for (const dir of dirs) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".csproj")) continue;
      const text = await readFile(join(dir, entry.name), "utf8").catch(() => "");
      const match = /<TargetFrameworks?>\s*([^<]{1,128})<\/TargetFrameworks?>/i.exec(text);
      if (!match) continue;
      for (const token of match[1]!.split(";")) {
        const tfm = /^net(8|9|10)\.0\b/i.exec(token.trim());
        if (tfm && installedRefMajors.has(tfm[1]!)) return `net${tfm[1]}.0`;
      }
    }
  }
  return "net10.0";
}

// csharp-ls 没有禁用项目求值的开关。只给它临时解决方案，不让它自动选择工作区内的工程。
async function solution(dir: string, workspaceRoot: string, sdkBase: string) {
  const tfm = await inferCSharpTfm(sdkBase, workspaceRoot);
  const root = workspaceRoot
    .replaceAll("\\", "/")
    .replace(/[%$@();*?'\x22]/g, (s) => `%${s.charCodeAt(0).toString(16)}`)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const source = `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup>
      <TargetFramework>${tfm}</TargetFramework>
      <EnableDefaultItems>false</EnableDefaultItems>
      <EnableNETAnalyzers>false</EnableNETAnalyzers>
      <RunAnalyzers>false</RunAnalyzers>
      <GenerateAssemblyInfo>false</GenerateAssemblyInfo>
      <GenerateTargetFrameworkAttribute>false</GenerateTargetFrameworkAttribute>
    </PropertyGroup>
    <ItemGroup>
      <Compile Include="${root}/**/*.cs" Exclude="${root}/**/obj/**;${root}/**/bin/**;${root}/**/node_modules/**;${root}/**/.git/**" />
    </ItemGroup>
  </Project>`;
  const sln = join(dir, "Navigation.slnx");
  await writeFile(join(dir, "Navigation.csproj"), source);
  await writeFile(sln, '<Solution><Project Path="Navigation.csproj" /></Solution>');
  await writeFile(
    join(dir, "NuGet.Config"),
    "<configuration><packageSources><clear /></packageSources></configuration>",
  );
  return sln;
}

async function csharpPack(dir: string, env: NodeJS.ProcessEnv) {
  const entry = join(dir, "tools", "net10.0", "any", "CSharpLanguageServer");
  await file(`${entry}.dll`);
  await file(`${entry}.deps.json`);
  await file(
    join(
      dirname(entry),
      "BuildHost-netcore",
      "Microsoft.CodeAnalysis.Workspaces.MSBuild.BuildHost.dll",
    ),
  );
  const { runtimeOptions } = JSON.parse(await readFile(`${entry}.runtimeconfig.json`, "utf8"));
  if (
    runtimeOptions.tfm !== "net10.0" ||
    runtimeOptions.framework.name !== "Microsoft.NETCore.App" ||
    runtimeOptions.framework.version !== "10.0.0"
  )
    return;
  return (sdk: Runtime) => csharpServer(sdk, entry, env);
}

function csharpServer(sdk: Runtime, entry: string, env: NodeJS.ProcessEnv): InstalledLspServer {
  const settings = { csharp: { analyzersEnabled: false, razorSupport: false } };
  return {
    id: "csharp-ls",
    command: sdk.command,
    args: [],
    extensions: { ".cs": "csharp" },
    heavy: true,
    reuse: false,
    settings,
    initializationOptions: settings,
    environment: {
      DOTNET_ROOT: sdk.base,
      DOTNET_HOST_PATH: sdk.command,
      PATH: [sdk.base, variable(env, "PATH")].filter(Boolean).join(delimiter),
      DOTNET_CLI_TELEMETRY_OPTOUT: "1",
      DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: "1",
      DOTNET_NOLOGO: "1",
      DOTNET_GENERATE_ASPNET_CERTIFICATE: "false",
      DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: "false",
      MSBUILDDISABLENODEREUSE: "1",
      MSBuildEnableWorkloadResolver: "false",
      ImportDirectoryBuildProps: "false",
      ImportDirectoryBuildTargets: "false",
      RestoreDuringBuild: "false",
      NuGetAudit: "false",
    },
    prepare: (workspaceRoot) =>
      temporary(async (cwd) => [
        `${entry}.dll`,
        "--solution",
        await solution(cwd, workspaceRoot, sdk.base),
      ]),
  };
}

export async function probeOptionalServers(
  root: string,
  env: NodeJS.ProcessEnv,
  mode: "status" | "load",
) {
  async function probe(id: Exclude<LspOptionalId, "dart">) {
    const java = id === "jdtls";
    const pack = await (
      java
        ? javaPack(join(root, "java", "jdtls"))
        : csharpPack(join(root, "csharp", "csharp-ls"), env)
    ).catch(() => undefined);
    // 状态页在缺包时也要独立报告 SDK；运行时则不为缺失的语言包遍历 PATH。
    const sdk =
      pack || mode === "status"
        ? await runtime(root, env, java ? "java" : "dotnet", java ? javaVersion : dotnet10)
        : undefined;
    return {
      status: { id, packInstalled: !!pack, ...(sdk && { sdkVersion: sdk.version }) },
      server: pack && sdk ? pack(sdk) : undefined,
    };
  }
  const results = isAbsolute(root)
    ? await Promise.all([probe("jdtls"), probe("csharp-ls"), probeDartServer(root, env)])
    : [];
  return {
    status: results.map(({ status }) => status),
    servers: results.flatMap(({ server }) => (server ? [server] : [])),
  };
}

export async function optionalServers(root: string, env: NodeJS.ProcessEnv) {
  return (await probeOptionalServers(root, env, "load")).servers;
}
