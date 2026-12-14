import { execFile } from "node:child_process";
import { open, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { childEnvironment, type InstalledLspServer } from "./server.js";

const run = promisify(execFile);
const TOOLCHAIN_PROBE_MS = 3000;

const MAX_CARGO_INSPECT_BYTES = 64 * 1024;

export async function isCargoWorkspace(file: string) {
  try {
    const handle = await open(file, "r");
    try {
      const buffer = Buffer.alloc(MAX_CARGO_INSPECT_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return /^\s*\[workspace\]/m.test(buffer.subarray(0, bytesRead).toString("utf8"));
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

// 外层清单可能排除了内层包，单看 [workspace] 无法确定 Cargo 实际归属。
// 仅在子包查询时让已发现的 Cargo 解析；定位失败仍从最近包启动，不能猜测外层根。
export async function locateCargoWorkspace(
  server: InstalledLspServer,
  manifest: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const cargo = server.cargoPath;
  if (!cargo || !isAbsolute(cargo)) return undefined;
  const output = await probeToolchain(
    server,
    cargo,
    ["locate-project", "--workspace", "--frozen", "--manifest-path", manifest],
    dirname(manifest),
    signal,
  );
  if (!output) return undefined;
  try {
    const path: unknown = JSON.parse(output)?.root;
    return typeof path === "string" ? path : undefined;
  } catch {
    return undefined;
  }
}

async function probeToolchain(
  server: InstalledLspServer,
  command: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  try {
    const lookup = run(command, args, {
      cwd,
      env: childEnvironment(server),
      signal,
      timeout: TOOLCHAIN_PROBE_MS,
      maxBuffer: MAX_CARGO_INSPECT_BYTES,
      windowsHide: true,
    });
    // execFile 的取消错误可能早于 close；释放定位任务前必须确认子进程已退出。
    const closed = new Promise<void>((resolve) => lookup.child.once("close", () => resolve()));
    const { stdout } = await lookup.finally(() => closed);
    signal?.throwIfAborted();
    return stdout.trim();
  } catch {
    // 工具链不可用时由调用方降级，取消不能作为解析失败恢复。
    signal?.throwIfAborted();
    return undefined;
  }
}

export async function hasRustSource(src?: string) {
  if (!src || !isAbsolute(src)) return false;
  const entries = await Promise.all(
    ["core", "alloc", "std"].map((name) =>
      stat(join(src, name, "src", "lib.rs")).then(
        (info) => info.isFile(),
        () => false,
      ),
    ),
  );
  return entries.every(Boolean);
}

// rustup 的工具链可按工程覆盖。查询冷启动时才运行 rustc，不在设置探测时执行程序，
// 也不把一个工程的标准库路径写回共享的服务定义。缺源码时禁止上游自行安装 rust-src。
export async function prepareRustServer(
  server: InstalledLspServer,
  root: string,
  signal: AbortSignal,
) {
  const rustc = server.rustcPath;
  if (!rustc || !isAbsolute(rustc)) return server;
  const options = server.initializationOptions;
  const cargo = options?.cargo;
  if (!cargo || typeof cargo !== "object" || !("sysroot" in cargo)) return server;
  const explicit =
    "sysrootSrc" in cargo && typeof cargo.sysrootSrc === "string" ? cargo.sysrootSrc : undefined;
  if (explicit && (await hasRustSource(explicit))) return server;
  const sysroot = await probeToolchain(server, rustc, ["--print", "sysroot"], root, signal);
  const src =
    sysroot && isAbsolute(sysroot)
      ? join(sysroot, "lib", "rustlib", "src", "rust", "library")
      : undefined;
  const available = await hasRustSource(src);
  signal.throwIfAborted();
  const rust = {
    ...options,
    cargo: {
      ...cargo,
      sysroot: available ? sysroot : null,
      sysrootSrc: available ? src : undefined,
    },
  };
  return { ...server, initializationOptions: rust, settings: { "rust-analyzer": rust } };
}
