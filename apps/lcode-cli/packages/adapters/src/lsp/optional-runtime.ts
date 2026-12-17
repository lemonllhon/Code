import { constants } from "node:fs";
import { access, readFile, readdir, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";

const exe = process.platform === "win32" ? ".exe" : "";
const minJava = 21;
// 在候选筛选时排除超长版本号，避免一份损坏的元数据使整个状态快照校验失败。
const maxSdkVersionLength = 64;
const descending = (a: string, b: string) => b.localeCompare(a, "en", { numeric: true });
const scoopJdkPattern =
  /^(?:openjdk|temurin|zulu|corretto|graalvm|microsoft|liberica|semeru|sapmachine|jdk)/i;

export interface Runtime {
  command: string;
  base: string;
  version: string;
  source: "system" | "managed";
}

export async function requireNonEmptyFile(path: string) {
  const info = await stat(path);
  if (!info.isFile() || !info.size) throw new Error("Incomplete language server or SDK");
}

export function envVariable(env: NodeJS.ProcessEnv, key: string) {
  const name =
    process.platform === "win32"
      ? Object.keys(env).find((k) => k.toUpperCase() === key.toUpperCase())
      : key;
  return name ? env[name] : undefined;
}

function localPath(path: string | undefined): path is string {
  return (
    Boolean(path) && isAbsolute(path!) && (process.platform !== "win32" || /^[a-z]:/i.test(path!))
  );
}

async function childSdkBins(
  parent: string,
  subpath: readonly string[],
  filter?: (name: string) => boolean,
) {
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  // 根因：仅以 entry.isDirectory() 过滤会跳过 macOS Homebrew `/Library/Java/JavaVirtualMachines/*.jdk`
  // 以及 Linux `/usr/lib/jvm/default-java` 等符号链接 JDK。
  // 修复依据：对符号链接通过 stat 核验其目标是否为目录，保留安全只读扫描语义。
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || (filter && !filter(entry.name))) continue;
    if (entry.isDirectory()) {
      names.push(entry.name);
      continue;
    }
    if (entry.isSymbolicLink()) {
      const targetInfo = await stat(join(parent, entry.name)).catch(() => undefined);
      if (targetInfo?.isDirectory()) names.push(entry.name);
    }
  }
  return names.sort(descending).map((name) => join(parent, name, ...subpath));
}

async function javaVersion(base: string) {
  await requireNonEmptyFile(join(base, "bin", `javac${exe}`));
  const release = await readFile(join(base, "release"), "utf8");
  const version = /^JAVA_VERSION="(\d+(?:\.\d+){0,3})(?:[-+][^"\r\n]+)?"/m.exec(release)?.[1];
  if (version && version.length <= maxSdkVersionLength && Number(version.split(".")[0]) >= minJava)
    return version;
  return undefined;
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
      .sort(descending);
    const checks = await Promise.allSettled(
      versions.map((version) =>
        Promise.all(files.map((part) => requireNonEmptyFile(join(dir, version, part)))),
      ),
    );
    const version = versions[checks.findIndex((check) => check.status === "fulfilled")];
    if (!version) return;
    if (folder === "sdk") sdkVersion = version;
  }
  return sdkVersion;
}

async function systemCandidateDirs(env: NodeJS.ProcessEnv, java: boolean) {
  const dirs: string[] = [];
  const home = envVariable(env, java ? "JAVA_HOME" : "DOTNET_ROOT");
  if (localPath(home)) dirs.push(java ? join(home, "bin") : home);
  const pathEntries = (envVariable(env, "PATH") ?? "").split(delimiter).filter(localPath);
  dirs.push(...pathEntries);

  const userHomes = [
    ...new Set([envVariable(env, "USERPROFILE"), envVariable(env, "HOME")].filter(localPath)),
  ];
  const scoop = envVariable(env, "SCOOP");
  const programFiles = process.platform === "win32" ? envVariable(env, "ProgramFiles") : undefined;

  if (java) {
    const sdkman = envVariable(env, "SDKMAN_DIR");
    if (localPath(sdkman)) dirs.push(join(sdkman, "candidates", "java", "current", "bin"));
    if (localPath(scoop)) {
      dirs.push(
        ...(await childSdkBins(join(scoop, "apps"), ["current", "bin"], (n) =>
          scoopJdkPattern.test(n),
        )),
      );
    }
    for (const userHome of userHomes) {
      dirs.push(join(userHome, ".sdkman", "candidates", "java", "current", "bin"));
      dirs.push(...(await childSdkBins(join(userHome, ".jdks"), ["bin"])));
      dirs.push(
        ...(await childSdkBins(join(userHome, ".local", "share", "mise", "installs", "java"), [
          "bin",
        ])),
      );
      dirs.push(...(await childSdkBins(join(userHome, ".asdf", "installs", "java"), ["bin"])));
      dirs.push(
        ...(await childSdkBins(join(userHome, "scoop", "apps"), ["current", "bin"], (n) =>
          scoopJdkPattern.test(n),
        )),
      );
      if (process.platform === "darwin") {
        dirs.push(
          ...(await childSdkBins(join(userHome, "Library", "Java", "JavaVirtualMachines"), [
            "Contents",
            "Home",
            "bin",
          ])),
        );
      }
    }
    if (localPath(programFiles)) {
      for (const vendor of [
        "Microsoft",
        "Eclipse Adoptium",
        "Java",
        "Zulu",
        "BellSoft",
        "Amazon Corretto",
        "Semeru",
      ]) {
        dirs.push(...(await childSdkBins(join(programFiles, vendor), ["bin"])));
      }
    }
    if (process.platform === "darwin") {
      const hasMacSystemPath =
        pathEntries.includes("/usr/bin") ||
        pathEntries.includes("/opt/homebrew/bin") ||
        pathEntries.includes("/usr/local/bin");
      if (hasMacSystemPath) {
        dirs.push(
          ...(await childSdkBins("/Library/Java/JavaVirtualMachines", ["Contents", "Home", "bin"])),
        );
        for (const formula of ["openjdk", "openjdk@25", "openjdk@21"]) {
          dirs.push(`/opt/homebrew/opt/${formula}/libexec/openjdk.jdk/Contents/Home/bin`);
          dirs.push(`/usr/local/opt/${formula}/libexec/openjdk.jdk/Contents/Home/bin`);
        }
      }
    } else if (process.platform === "linux" && pathEntries.includes("/usr/bin")) {
      dirs.push(...(await childSdkBins("/usr/lib/jvm", ["bin"])));
      dirs.push(...(await childSdkBins("/usr/lib64/jvm", ["bin"])));
      dirs.push(...(await childSdkBins("/usr/java", ["bin"])));
    }
    return dirs;
  }

  if (localPath(scoop)) dirs.push(join(scoop, "apps", "dotnet-sdk", "current"));
  for (const userHome of userHomes) {
    dirs.push(join(userHome, ".dotnet"));
    dirs.push(join(userHome, "scoop", "apps", "dotnet-sdk", "current"));
  }
  if (localPath(programFiles)) dirs.push(join(programFiles, "dotnet"));
  if (process.platform === "darwin") {
    const hasMacSystemPath =
      pathEntries.includes("/usr/bin") ||
      pathEntries.includes("/opt/homebrew/bin") ||
      pathEntries.includes("/usr/local/bin");
    if (hasMacSystemPath) {
      dirs.push(
        "/usr/local/share/dotnet",
        "/opt/homebrew/opt/dotnet@10/libexec",
        "/opt/homebrew/opt/dotnet/libexec",
        "/usr/local/opt/dotnet@10/libexec",
        "/usr/local/opt/dotnet/libexec",
      );
    }
  } else if (process.platform === "linux" && pathEntries.includes("/usr/bin")) {
    dirs.push(
      "/usr/share/dotnet",
      "/usr/lib/dotnet",
      "/usr/lib64/dotnet",
      "/snap/dotnet-sdk/current",
    );
  }
  return dirs;
}

const normalizeKey = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

// 发现阶段只看安装元数据；不能用 java -version 或 dotnet --info 预热子进程。
export async function probeRuntimeSdk(
  root: string,
  env: NodeJS.ProcessEnv,
  name: "java" | "dotnet",
): Promise<Runtime | undefined> {
  const java = name === "java";
  const sdkVersion = java ? javaVersion : dotnet10;
  const dirs = await systemCandidateDirs(env, java);
  const fallback = join(root, "runtimes", java ? "jdk" : "dotnet");
  if (java && process.platform === "darwin") dirs.push(join(fallback, "Contents", "Home", "bin"));
  dirs.push(java ? join(fallback, "bin") : fallback);
  const fallbackRoot = normalizeKey(await realpath(fallback).catch(() => fallback));

  for (const dir of new Set(dirs.filter(localPath))) {
    try {
      const command = await realpath(join(dir, name + exe));
      const base = java ? dirname(dirname(command)) : dirname(command);
      await requireNonEmptyFile(command);
      await access(command, constants.X_OK);
      const version = await sdkVersion(base);
      if (!version) continue;
      const rel = relative(fallbackRoot, normalizeKey(command));
      const isManaged = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
      return { command, base, version, source: isManaged ? "managed" : "system" };
    } catch {
      // 用户首选位置可能指向旧版或仅有 Runtime，继续检查其余绝对路径。
    }
  }
  return undefined;
}
