import { posix, win32 } from "node:path";
import type { LocalIO } from "./local-io.js";

const floor = "0.169.1";
function compatible(version: unknown): string | undefined {
  if (
    typeof version !== "string" ||
    !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/u.test(version)
  )
    return;
  const [major, minor, patch] = version.split(".").map(Number);
  return major! > 0 || minor! > 169 || (minor === 169 && patch! >= 1) ? version : floor;
}

export async function codexCatalogVersion(io: LocalIO, signal?: AbortSignal): Promise<string> {
  const windows = io.platform === "win32";
  const path = windows ? win32 : posix;
  const dirs = (io.environment.PATH ?? io.environment.Path ?? "").split(path.delimiter);
  const bounds = AbortSignal.timeout(2000);
  const bounded = signal ? AbortSignal.any([signal, bounds]) : bounds;
  for (const dir of new Set(dirs)) {
    signal?.throwIfAborted();
    if (bounds.aborted) break;
    if (!path.isAbsolute(dir)) continue;
    // 不从项目目录或包管理器注入的项目命令目录执行程序。显式路径也避免 Windows 搜索当前目录。
    const local = path.relative(process.cwd(), dir);
    if (
      (!path.isAbsolute(local) && local !== ".." && !local.startsWith(".." + path.sep)) ||
      (path.basename(dir) === ".bin" && path.basename(path.dirname(dir)) === "node_modules")
    )
      continue;
    const binary = path.join(dir, windows ? "codex.exe" : "codex");
    try {
      if (await io.isExecutable?.(binary)) {
        const output = await io.run(binary, ["--version"], bounded);
        const version = compatible(/^codex-cli (\S+)$/u.exec(output.trim())?.[1]);
        if (version) return version;
      }
    } catch {
      signal?.throwIfAborted();
    }
    // Windows npm 包装器不能经 shell 执行；读取同一安装前缀的包清单。
    const modules = windows
      ? path.join(dir, "node_modules")
      : path.resolve(dir, "../lib/node_modules");
    try {
      const pkg = JSON.parse(await io.read(path.join(modules, "@openai/codex/package.json")));
      const version = pkg?.name === "@openai/codex" && compatible(pkg.version);
      if (version) return version;
    } catch {
      /* 下一个 PATH 目录可能有完整安装。 */
    }
  }
  signal?.throwIfAborted();
  return floor;
}
