import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { promisify } from "node:util";
import { childEnvironment, type InstalledLspServer } from "./server.js";

const locate = promisify(execFile);
const CARGO_LOCATE_MS = 3000;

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
  signal?.throwIfAborted();
  try {
    const lookup = locate(
      cargo,
      ["locate-project", "--workspace", "--frozen", "--manifest-path", manifest],
      {
        cwd: dirname(manifest),
        env: childEnvironment(server),
        signal,
        timeout: CARGO_LOCATE_MS,
        maxBuffer: MAX_CARGO_INSPECT_BYTES,
        windowsHide: true,
      },
    );
    // execFile 的取消错误可能早于 close；释放定位任务前必须确认子进程已退出。
    const closed = new Promise<void>((resolve) => lookup.child.once("close", () => resolve()));
    const { stdout } = await lookup.finally(() => closed);
    signal?.throwIfAborted();
    const path: unknown = JSON.parse(stdout)?.root;
    return typeof path === "string" ? path : undefined;
  } catch {
    // 工具链不可用或清单尚不完整时保留最近包；取消不能作为解析失败恢复。
    signal?.throwIfAborted();
    return undefined;
  }
}
