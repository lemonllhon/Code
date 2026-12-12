import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, opendir, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  shouldSpawnInDetachedProcessGroup,
  terminateProcessTreeAndWait,
} from "#src/foundation/process/processTreeTerminator.js";

const manifestLimit = 32;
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
  if (typeof manifest !== "string" || manifest.length > 268) return;
  if (manifest !== "Cargo.toml") {
    const [name, file, ...extra] = manifest.split("/");
    if (
      !name ||
      name.startsWith(".") ||
      skip.has(name.toLowerCase()) ||
      /[\u005c:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[. ]$/u.test(name) ||
      file !== "Cargo.toml" ||
      extra.length
    )
      return;
  }
  const file = join(root, manifest);
  const parent = dirname(file);
  try {
    if (!(await lstat(parent)).isDirectory() || (await realpath(parent)) !== parent) return;
    for (const path of [file, join(parent, "Cargo.lock")]) {
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1 || (await realpath(path)) !== path) return;
    }
    return file;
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
      if (!entry.isDirectory()) continue;
      const manifest = `${entry.name}/Cargo.toml`;
      if (await cargoManifestPath(root, manifest)) result.push(manifest);
      if (result.length === manifestLimit) break;
    }
  } catch {
    // 目录无法枚举时，仍保留已验证的清单。
  }
  return result;
}

function outside(root: string, path: string) {
  const rel = relative(root, path);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

type CargoResult = "ok" | "failed" | "aborted";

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
  return (file: string, offline: boolean, signal?: AbortSignal) =>
    new Promise<CargoResult>((resolve) => {
      if (signal?.aborted) return resolve("aborted");
      const detached = shouldSpawnInDetachedProcessGroup();
      const started = Date.now();
      const args = ["fetch", "--locked"];
      if (offline) args.push("--offline");
      args.push("--manifest-path", file);
      let child: ChildProcess;
      try {
        child = spawn(command, args, {
          cwd: dirname(file),
          shell: false,
          windowsHide: true,
          stdio: "ignore",
          detached,
          env: offline ? { ...env, CARGO_NET_OFFLINE: "true" } : env,
        });
      } catch {
        return resolve("aborted");
      }
      let exited: number | undefined;
      let stopping = false;
      const finish = (result: CargoResult) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        resolve(result);
      };
      const stop = async () => {
        if (stopping) return;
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
        finish("aborted");
      };
      const timer = setTimeout(stop, timeoutMs);
      signal?.addEventListener("abort", stop, { once: true });
      child.once("error", () => {
        if (!stopping) finish("aborted");
      });
      child.once("exit", (code) => {
        exited = Date.now();
        // 只有 Cargo 自行返回非零退出码才能触发上层联网复核，信号退出和回收都不行。
        if (!stopping) finish(code === null ? "aborted" : code === 0 ? "ok" : "failed");
      });
    });
}
