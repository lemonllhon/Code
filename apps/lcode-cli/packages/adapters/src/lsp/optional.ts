import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import type { LspOptionalId } from "@lcode/shared";
import { probeDartServer } from "./dart.js";
import {
  envVariable,
  probeRuntimeSdk,
  requireNonEmptyFile,
  type Runtime,
} from "./optional-runtime.js";
import type { InstalledLspServer } from "./server.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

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

async function findPluginJar(plugins: string, entries: readonly string[], prefix: string) {
  const candidates = entries
    .filter((name) => name.startsWith(prefix) && name.endsWith(".jar"))
    .sort()
    .reverse();
  for (const name of candidates) {
    try {
      await requireNonEmptyFile(join(plugins, name));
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
  const canWatch = supportsRecursiveWatch();
  return {
    id: "jdtls",
    command: jdk.command,
    args: [],
    extensions: { ".java": "java" },
    watchIgnoredDirs: ["target", "build", ".gradle"],
    heavy: true,
    reuse: canWatch,
    ...(canWatch ? { watchMode: "didChangeWatchedFiles" as const } : {}),
    allowUnversionedPushDiagnostics: true,
    workspaceIncompleteOps: "cross_file",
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
  await requireNonEmptyFile(`${entry}.dll`);
  await requireNonEmptyFile(`${entry}.deps.json`);
  await requireNonEmptyFile(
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
  const canWatch = supportsRecursiveWatch();
  return {
    id: "csharp-ls",
    command: sdk.command,
    args: [],
    extensions: { ".cs": "csharp" },
    watchIgnoredDirs: ["obj", "bin"],
    heavy: true,
    reuse: canWatch,
    ...(canWatch ? { watchMode: "didChangeWatchedFiles" as const } : {}),
    invalidateOnStructureChange: true,
    workspaceIncompleteOps: "cross_file",
    settings,
    initializationOptions: settings,
    environment: {
      DOTNET_ROOT: sdk.base,
      DOTNET_HOST_PATH: sdk.command,
      PATH: [sdk.base, envVariable(env, "PATH")].filter(Boolean).join(delimiter),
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
        ? await probeRuntimeSdk(root, env, java ? "java" : "dotnet")
        : undefined;
    return {
      status: {
        id,
        packInstalled: !!pack,
        ...(sdk && { sdkVersion: sdk.version, sdkSource: sdk.source }),
      },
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
