import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, opendir, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  shouldSpawnInDetachedProcessGroup,
  terminateProcessTreeAndWait,
} from "#src/foundation/process/processTreeTerminator.js";

const manifestLimit = 32;
const maxManifestDepth = 3;
const maxInspectedEntries = 512;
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

function isValidFolderSegment(name: string) {
  return (
    Boolean(name) &&
    !name.startsWith(".") &&
    !skip.has(name.toLowerCase()) &&
    !/[\u005c:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[. ]$/u.test(name)
  );
}

export async function cargoManifestPath(root: string, manifest: string) {
  if (typeof manifest !== "string" || manifest.length > 268) return;
  const parts = manifest.split("/");
  const fileName = parts.pop();
  if (fileName !== "Cargo.toml" || parts.length > maxManifestDepth) return;
  if (!parts.every(isValidFolderSegment)) return;
  const file = join(root, manifest);
  try {
    let dir = root;
    if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir) return;
    for (const part of parts) {
      dir = join(dir, part);
      if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir) return;
    }
    for (const path of [file, join(dir, "Cargo.lock")]) {
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1 || (await realpath(path)) !== path) return;
    }
    return file;
  } catch (error) {
    // 锁文件缺失可以跳过；权限或磁盘故障若也当成不存在，会把其余工程的成功误报为整组就绪。
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function listCargoManifests(
  root: string,
  onError?: (error: unknown) => void,
  signal?: AbortSignal,
) {
  const result: string[] = [];
  let inspected = 0;
  function report(error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    if (!onError) throw error;
    onError(error);
  }
  if (signal?.aborted) return result;
  try {
    if ((await realpath(root)) !== root) return result;
  } catch (error) {
    report(error);
    return result;
  }
  if (signal?.aborted) return result;
  try {
    if (await cargoManifestPath(root, "Cargo.toml")) result.push("Cargo.toml");
  } catch (error) {
    report(error);
  }
  // 广度优先扫描最多三级普通子目录（覆盖 crates/foo/Cargo.toml、apps/app/src-tauri/Cargo.toml）。
  const queue: Array<{ rel: string; depth: number }> = [{ rel: "", depth: 0 }];
  for (const current of queue) {
    if (signal?.aborted || result.length >= manifestLimit || inspected >= maxInspectedEntries) {
      break;
    }
    const abs = current.rel ? join(root, current.rel) : root;
    const entries: string[] = [];
    try {
      for await (const entry of await opendir(abs)) {
        if (signal?.aborted || ++inspected > maxInspectedEntries) break;
        if (!entry.isDirectory() || !isValidFolderSegment(entry.name)) continue;
        entries.push(entry.name);
      }
    } catch (error) {
      report(error);
    }
    entries.sort();
    for (const name of entries) {
      if (signal?.aborted || result.length >= manifestLimit) break;
      const relDir = current.rel ? `${current.rel}/${name}` : name;
      const nextDepth = current.depth + 1;
      const manifest = `${relDir}/Cargo.toml`;
      try {
        if (await cargoManifestPath(root, manifest)) {
          result.push(manifest);
          // 已命中有锁的 Cargo 工作区/工程根后不再深入其子 crate，避免重复拉取。
          continue;
        }
        if (nextDepth < maxManifestDepth) {
          const absDir = join(root, relDir);
          if ((await realpath(absDir)) === absDir) {
            queue.push({ rel: relDir, depth: nextDepth });
          }
        }
      } catch (error) {
        report(error);
      }
    }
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
  signal?: AbortSignal,
) {
  let executable: string | undefined;
  const paths = new Set<string>();
  const rawPathEntries = (source.PATH ?? source.Path ?? "").split(delimiter).filter(Boolean);
  const searchEntries = [...rawPathEntries];
  if (process.platform !== "win32") {
    const cargoHome = source.CARGO_HOME?.trim();
    if (cargoHome) searchEntries.push(join(cargoHome, "bin"));
    if (rawPathEntries.length > 0) {
      const home = source.HOME?.trim();
      if (home) searchEntries.push(join(home, ".cargo", "bin"), join(home, ".local", "bin"));
      searchEntries.push("/opt/homebrew/bin", "/usr/local/bin");
    }
  }
  for (const entry of searchEntries) {
    if (signal?.aborted) return;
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
