import { constants } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import type { InstalledLspServer } from "./server.js";

const windows = process.platform === "win32";
const executable = windows ? "dart.exe" : "dart";
const snapshots = ["analysis_server.dart.snapshot", "analysis_server_aot.dart.snapshot"];

function localPath(path: string) {
  // Windows also treats drive-relative roots and network shares as absolute.
  return isAbsolute(path) && (!windows || /^[a-z]:/i.test(path));
}

function candidates(env: NodeJS.ProcessEnv) {
  const variable = (key: string) => {
    const name = windows ? Object.keys(env).find((k) => k.toUpperCase() === key) : key;
    return name ? env[name] : undefined;
  };
  const dirs = new Set<string>();
  const sdk = variable("DART_SDK");
  const flutter = variable("FLUTTER_ROOT");
  const cached = (bin: string) => join(bin, "cache", "dart-sdk", "bin");
  if (sdk && localPath(sdk)) dirs.add(join(sdk, "bin"));
  if (flutter && localPath(flutter)) dirs.add(cached(join(flutter, "bin")));
  for (const dir of (variable("PATH") ?? "").split(delimiter)) {
    if (!localPath(dir)) continue;
    dirs.add(dir);
    dirs.add(cached(dir));
  }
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

async function sdkCommand(dir: string) {
  const command = await realpath(join(dir, executable));
  const name = basename(command);
  if (!localPath(command) || (windows ? name.toLowerCase() : name) !== executable) return;
  if (!(await stat(command)).isFile()) return;
  await access(command, constants.X_OK);
  for (const snapshot of snapshots) {
    const info = await stat(join(dirname(command), "snapshots", snapshot)).catch(() => undefined);
    if (info?.isFile() && info.size && (await nativeBinary(command))) return command;
  }
}

export async function dartServer(env: NodeJS.ProcessEnv): Promise<InstalledLspServer | undefined> {
  for (const dir of candidates(env)) {
    const command = await sdkCommand(dir).catch(() => undefined);
    if (!command) continue;
    return {
      id: "dart",
      command,
      args: ["language-server", "--protocol=lsp"],
      extensions: { ".dart": "dart" },
      reuse: false,
      environment: { DART_SUPPRESS_ANALYTICS: "true", FLUTTER_SUPPRESS_ANALYTICS: "true" },
      initializationOptions: { onlyAnalyzeProjectsWithOpenFiles: true },
      settings: { dart: {} },
    };
  }
}
