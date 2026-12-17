import { constants } from "node:fs";
import { access, open, readFile, realpath, stat } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { InstalledLspServer } from "./server.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

const windows = process.platform === "win32";
const executable = windows ? "dart.exe" : "dart";
const snapshots = ["analysis_server.dart.snapshot", "analysis_server_aot.dart.snapshot"];
const maxSdkVersionLength = 64;

function localPath(path: string) {
  // Windows also treats drive-relative roots and network shares as absolute.
  return isAbsolute(path) && (!windows || /^[a-z]:/i.test(path));
}

function candidates(env: NodeJS.ProcessEnv, packsRoot?: string) {
  const variable = (key: string) => {
    const name = windows ? Object.keys(env).find((k) => k.toUpperCase() === key) : key;
    return name ? env[name] : undefined;
  };
  const dirs = new Set<string>();
  const add = (dir: string | undefined) => {
    if (dir && localPath(dir)) dirs.add(dir);
  };
  const cached = (bin: string) => join(bin, "cache", "dart-sdk", "bin");
  const sdk = variable("DART_SDK");
  const flutter = variable("FLUTTER_ROOT");
  if (sdk && localPath(sdk)) add(join(sdk, "bin"));
  if (flutter && localPath(flutter)) add(cached(join(flutter, "bin")));
  const pathEntries = (variable("PATH") ?? "").split(delimiter).filter(localPath);
  for (const dir of pathEntries) {
    add(dir);
    add(cached(dir));
  }
  const fvm = variable("FVM_HOME");
  if (fvm && localPath(fvm)) add(cached(join(fvm, "default", "bin")));
  const scoop = variable("SCOOP");
  if (scoop && localPath(scoop)) {
    add(join(scoop, "apps", "dart", "current", "bin"));
    add(cached(join(scoop, "apps", "flutter", "current", "bin")));
  }
  const localAppData = variable("LOCALAPPDATA");
  if (localAppData && localPath(localAppData)) {
    add(cached(join(localAppData, "Flutter", "bin")));
    add(cached(join(localAppData, "Programs", "Flutter", "bin")));
  }
  for (const home of [variable("USERPROFILE"), variable("HOME")]) {
    if (!home || !localPath(home)) continue;
    add(cached(join(home, "fvm", "default", "bin")));
    add(join(home, "scoop", "apps", "dart", "current", "bin"));
    add(cached(join(home, "scoop", "apps", "flutter", "current", "bin")));
    add(cached(join(home, "flutter", "bin")));
    add(cached(join(home, "development", "flutter", "bin")));
    add(cached(join(home, "snap", "flutter", "common", "flutter", "bin")));
  }
  if (process.platform === "darwin") {
    const hasMacSystemPath =
      pathEntries.includes("/usr/bin") ||
      pathEntries.includes("/opt/homebrew/bin") ||
      pathEntries.includes("/usr/local/bin");
    if (hasMacSystemPath) {
      add("/opt/homebrew/opt/dart/libexec/bin");
      add(cached("/opt/homebrew/Caskroom/flutter/latest/flutter/bin"));
      add(cached("/opt/homebrew/share/flutter/bin"));
      add("/usr/local/opt/dart/libexec/bin");
      add(cached("/usr/local/Caskroom/flutter/latest/flutter/bin"));
      add(cached("/usr/local/share/flutter/bin"));
    }
  } else if (process.platform === "linux" && pathEntries.includes("/usr/bin")) {
    add("/usr/lib/dart/bin");
    add("/opt/dart-sdk/bin");
    add(cached("/opt/flutter/bin"));
    add(cached("/snap/flutter/current/bin"));
  }
  if (packsRoot && localPath(packsRoot)) add(join(packsRoot, "dart", "dart", "bin"));
  return dirs;
}

// Flutter also ships an executable shell script named dart. Never run it to probe the SDK.
async function nativeBinary(command: string) {
  const file = await open(command);
  try {
    const header = Buffer.alloc(4);
    if ((await file.read(header)).bytesRead !== header.length) return false;
    if (windows) return header.toString("ascii", 0, 2) === "MZ";
    const magic = header.toString("hex");
    if (process.platform === "darwin") return ["cffaedfe", "cafebabe", "cafebabf"].includes(magic);
    return magic === "7f454c46";
  } finally {
    await file.close();
  }
}

async function verifyNativeDartCommand(command: string) {
  const name = basename(command);
  if (!localPath(command) || (windows ? name.toLowerCase() : name) !== executable) return;
  if (!(await stat(command)).isFile()) return;
  await access(command, constants.X_OK);
  for (const snapshot of snapshots) {
    const info = await stat(join(dirname(command), "snapshots", snapshot)).catch(() => undefined);
    if (info?.isFile() && info.size && (await nativeBinary(command))) return command;
  }
  return undefined;
}

async function sdkCommand(dir: string) {
  const command = await realpath(join(dir, executable));
  const direct = await verifyNativeDartCommand(command);
  if (direct) return direct;
  // 根因：macOS/Linux 上软链到 /opt/homebrew/bin/dart 或 /usr/local/bin/dart 的 Flutter 包装脚本本身不是原生二进制，
  // 需基于 realpath 后的真实脚本目录定位同级 cache/dart-sdk/bin/dart。
  const cachedPath = join(dirname(command), "cache", "dart-sdk", "bin", executable);
  const resolvedCached = await realpath(cachedPath).catch(() => undefined);
  return resolvedCached ? verifyNativeDartCommand(resolvedCached) : undefined;
}

async function dartSdkVersion(command: string) {
  try {
    const raw = await readFile(join(dirname(dirname(command)), "version"), "utf8");
    const version = raw.split(/\r?\n/, 1)[0]?.trim();
    if (
      version &&
      version.length <= maxSdkVersionLength &&
      /^[0-9][0-9a-zA-Z.+_-]{0,63}$/.test(version)
    )
      return version;
  } catch {
    // 最小测试夹具可能未附带 version 文件，不阻塞已确认完整的原生二进制与快照。
  }
  return undefined;
}

function createDartServer(command: string): InstalledLspServer {
  const canWatch = supportsRecursiveWatch();
  return {
    id: "dart",
    command,
    args: ["language-server", "--protocol=lsp"],
    extensions: { ".dart": "dart" },
    watchIgnoredDirs: [".dart_tool", "build"],
    heavy: true,
    reuse: canWatch,
    ...(canWatch ? { watchMode: "invalidate" as const } : {}),
    environment: { DART_SUPPRESS_ANALYTICS: "true", FLUTTER_SUPPRESS_ANALYTICS: "true" },
    initializationOptions: { onlyAnalyzeProjectsWithOpenFiles: true },
    settings: { dart: {} },
  };
}

async function isManagedDartCommand(packsRoot: string, command: string): Promise<boolean> {
  if (!localPath(packsRoot)) return false;
  const managedRoot = join(packsRoot, "dart", "dart");
  const canonicalRoot = await realpath(managedRoot).catch(() => managedRoot);
  const rel = relative(
    windows ? canonicalRoot.toLowerCase() : canonicalRoot,
    windows ? command.toLowerCase() : command,
  );
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

export async function probeDartServer(
  packsRoot: string,
  env: NodeJS.ProcessEnv,
): Promise<{
  status: {
    id: "dart";
    packInstalled: boolean;
    sdkVersion?: string;
    sdkSource?: "system" | "managed";
  };
  server: InstalledLspServer | undefined;
}> {
  for (const dir of candidates(env, packsRoot)) {
    const command = await sdkCommand(dir).catch(() => undefined);
    if (!command) continue;
    const sdkVersion = await dartSdkVersion(command);
    // 根因：系统 Dart SDK 与托管副本共存时未上报 sdkSource，导致界面按 managed 布尔值误标系统 SDK 为托管。
    // 修复依据：与 jdtls/csharp-ls 保持一致，依据真实命中路径输出 sdkSource ("managed" | "system")。
    const sdkSource = (await isManagedDartCommand(packsRoot, command)) ? "managed" : "system";
    return {
      status: {
        id: "dart" as const,
        packInstalled: true,
        ...(sdkVersion ? { sdkVersion } : {}),
        sdkSource,
      },
      server: createDartServer(command),
    };
  }
  return {
    status: { id: "dart" as const, packInstalled: false },
    server: undefined,
  };
}

export async function dartServer(
  env: NodeJS.ProcessEnv,
  packsRoot?: string,
): Promise<InstalledLspServer | undefined> {
  for (const dir of candidates(env, packsRoot)) {
    const command = await sdkCommand(dir).catch(() => undefined);
    if (command) return createDartServer(command);
  }
  return undefined;
}
