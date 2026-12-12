import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, opendir, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { LSP_CARGO_MANIFEST_LIMIT, lspCargoManifestSchema } from "@lcode/shared";
import {
  shouldSpawnInDetachedProcessGroup,
  terminateProcessTreeAndWait,
} from "#src/foundation/process/processTreeTerminator.js";

const skip = new Set([
  "target",
  "vendor",
  "node_modules",
  "build",
  "dist",
  "out",
  "obj",
  "deps",
  "third_party",
  "third-party",
  "coverage",
  "__pycache__",
]);

export async function cargoManifestPath(root: string, manifest: string) {
  if (!lspCargoManifestSchema.safeParse(manifest).success) return;
  const file = join(root, manifest);
  const parent = dirname(file);
  try {
    if (!(await lstat(parent)).isDirectory() || (await realpath(parent)) !== parent) return;
    const info = await lstat(file);
    if (info.isFile() && info.nlink === 1 && (await realpath(file)) === file) return file;
  } catch {
    // 不可访问或已消失的项不参与发现，也不能用于执行。
  }
}

export async function listCargoManifests(root: string) {
  const result: string[] = [];
  let inspected = 0;
  try {
    if ((await realpath(root)) !== root) return result;
    if (await cargoManifestPath(root, "Cargo.toml")) result.push("Cargo.toml");
    for await (const entry of await opendir(root)) {
      if (++inspected > 256) break;
      if (!entry.isDirectory() || skip.has(entry.name.toLowerCase())) continue;
      const manifest = `${entry.name}/Cargo.toml`;
      if (await cargoManifestPath(root, manifest)) result.push(manifest);
      if (result.length === LSP_CARGO_MANIFEST_LIMIT) break;
    }
  } catch {
    // 目录无法枚举时，仍可显示已验证的根清单。
  }
  return result;
}

function outside(root: string, path: string) {
  const rel = relative(root, path);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

export async function prepareCargo(
  root: string,
  source: NodeJS.ProcessEnv = process.env,
  timeoutMs = 120_000,
) {
  let executable: string | undefined;
  const paths = new Set<string>();
  for (const entry of (source.PATH ?? source.Path ?? "").split(delimiter)) {
    if (!isAbsolute(entry) || !outside(root, entry)) continue;
    if (process.platform === "win32" && entry[1] !== ":") continue;
    const dir = await realpath(entry).catch(() => undefined);
    if (!dir || !outside(root, dir) || dir.includes(delimiter) || paths.has(dir)) continue;
    paths.add(dir);
    if (executable) continue;
    const candidate = join(dir, process.platform === "win32" ? "cargo.exe" : "cargo");
    try {
      if (!outside(root, await realpath(candidate)) || !(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      // rustup 按 argv[0] 分派代理，验证真实路径后仍以 cargo 名称启动。
      executable = candidate;
    } catch {
      continue;
    }
  }
  if (!executable) return;
  const env: NodeJS.ProcessEnv = {
    PATH: [...paths].join(delimiter),
    RUSTUP_AUTO_INSTALL: "0",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "Never",
    SSH_ASKPASS_REQUIRE: "never",
    CARGO_TERM_COLOR: "never",
    NoDefaultCurrentDirectoryInExePath: "1",
  };
  for (const key of [
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "APPDATA",
    "LOCALAPPDATA",
    "CARGO_HOME",
    "RUSTUP_HOME",
  ]) {
    const value = source[key];
    if (value && isAbsolute(value) && outside(root, value)) env[key] = value;
  }
  for (const key of [
    "CARGO_NET_OFFLINE",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
  ]) {
    if (source[key]) env[key] = source[key];
  }
  const command = executable;
  return (file: string) =>
    new Promise<boolean>((finish) => {
      const detached = shouldSpawnInDetachedProcessGroup();
      const started = Date.now();
      const child = spawn(command, ["fetch", "--locked", "--manifest-path", file], {
        cwd: dirname(file),
        shell: false,
        windowsHide: true,
        stdio: "ignore",
        detached,
        env,
      });
      let exited: number | undefined;
      let stopping = false;
      const timer = setTimeout(async () => {
        stopping = true;
        await terminateProcessTreeAndWait(child, {
          ownedProcessGroupId: detached ? child.pid : undefined,
          ownedProcessStartedAtMs: started,
          resolveOwnedProcessExitedAtMs: () => exited,
          forceAfterMs: 1000,
          waitAfterForceMs: 3000,
          windowsCleanupDeadlineAtMs: Date.now() + 6000,
        }).catch(() => undefined);
        if (exited === undefined) {
          child.kill("SIGKILL");
          child.unref();
        }
        finish(false);
      }, timeoutMs);
      child.once("error", () => {
        clearTimeout(timer);
        if (!stopping) finish(false);
      });
      child.once("exit", (code) => {
        exited = Date.now();
        clearTimeout(timer);
        if (!stopping) finish(code === 0);
      });
    });
}
