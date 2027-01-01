import {
  spawn,
  type ChildProcessByStdio,
  type SpawnOptionsWithStdioTuple,
} from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { Duplex, type Readable, type Writable } from "node:stream";

type AccessProcess = ChildProcessByStdio<Writable, Readable, null>;
interface AccessRuntime {
  findExecutable?: () => Promise<string | undefined>;
  spawnProcess?: (
    executable: string,
    argv: string[],
    options: SpawnOptionsWithStdioTuple<"pipe", "pipe", "ignore">,
  ) => AccessProcess;
}

function isLocalInstallPath(path: string, cwd: string): boolean {
  // 包管理器会把项目及上层工作区的 .bin 自动注入 PATH，不能让项目依赖充当本机代理。
  if (/(?:^|[\\/])node_modules[\\/]\.bin(?:[\\/]|$)/i.test(path)) return false;
  if (!isAbsolute(path) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(path)))
    return false;
  const rel = relative(cwd, path);
  if (!rel) return false;
  if (cwd === parse(cwd).root || cwd === homedir()) return true;
  return isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
}

async function findCloudflared(): Promise<string | undefined> {
  const windows = process.platform === "win32";
  // 从 Finder 启动的 macOS 应用通常没有 Homebrew PATH，显式兼容两种 CPU 的安装位置。
  const locations = windows
    ? [
        join(process.env["ProgramFiles"] || "C:\\Program Files", "cloudflared"),
        join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "cloudflared"),
        join(homedir(), "AppData", "Local", "Microsoft", "WinGet", "Links"),
      ]
    : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", join(homedir(), ".local", "bin")];
  const path = process.env["PATH"] ?? "";
  const cwd = resolve(process.cwd());
  for (const entry of new Set([...path.split(delimiter), ...locations])) {
    // 不信任当前项目或相对 PATH 中的同名程序。Windows 不允许隐式当前盘或 UNC 路径。
    const dir = entry.trim().replace(/^"(.+)"$/, "$1");
    if (!isLocalInstallPath(dir, cwd)) continue;
    try {
      const executable = await realpath(join(dir, windows ? "cloudflared.exe" : "cloudflared"));
      if (!isLocalInstallPath(executable, cwd) || !(await stat(executable)).isFile()) continue;
      await access(executable, constants.X_OK);
      return executable;
    } catch {
      // PATH 中可含已卸载程序的目录，继续查找下一个安装位置。
      continue;
    }
  }
  return undefined;
}

function launchError(): Error {
  return new Error("无法启动 cloudflared，请检查本机安装路径和执行权限");
}

function tunnelError(): Error {
  return new Error("Cloudflare Access 隧道已断开，请检查访问授权、主机名和隧道状态");
}

export async function openCloudflareAccessSocket(
  destination: { host: string; port: number },
  signal: AbortSignal,
  { findExecutable = findCloudflared, spawnProcess = spawn }: AccessRuntime = {},
): Promise<Duplex> {
  // 只接受主机名，绝不解释配置文件中的命令、URL、选项或额外参数。
  const { host } = destination;
  if (
    host.length > 253 ||
    host.split(".").some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))
  ) {
    throw new Error("Cloudflare Access 需要有效的主机名，请勿填写协议、端口或命令参数");
  }
  signal.throwIfAborted();
  const executable = await findExecutable();
  signal.throwIfAborted();
  if (!executable) throw new Error("请在本机安装 cloudflared 并确认其在 PATH 中可用");

  let child: AccessProcess;
  try {
    child = spawnProcess(executable, ["access", "ssh", "--hostname", host], {
      cwd: homedir(),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
  } catch {
    throw launchError();
  }
  return new Promise((resolveSocket, reject) => {
    let started = false;
    const abort = () => {
      if (!started) reject(new Error("SSH 连接已取消"));
      socket.destroy();
    };
    // ssh2 拥有双工流。保留背压和原始字节，并把失败收敛到不包含参数或登录链接的错误。
    const socket = new Duplex({
      read() {
        child.stdout.resume();
      },
      write(chunk, encoding, callback) {
        child.stdin.write(chunk, encoding, (error) => callback(error ? tunnelError() : null));
      },
      final(callback) {
        child.stdin.end(callback);
      },
      destroy(error, callback) {
        signal.removeEventListener("abort", abort);
        child.stdin.destroy();
        child.stdout.destroy();
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        callback(error);
      },
    });
    const fail = () => {
      if (socket.destroyed) return;
      if (!started) reject(launchError());
      socket.destroy(started ? tunnelError() : undefined);
    };
    // 启动成功与 ssh2 接管之间也可能提前退出。保留错误供接管时读取，避免未捕获异常。
    socket.on("error", () => {});
    socket.pause();
    child.stdout.pause();
    child.stdout.on("data", (bytes: Buffer) => {
      if (!socket.push(bytes)) child.stdout.pause();
    });
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stdout.once("end", fail);
    child.on("error", fail);
    child.once("close", fail);
    child.once("spawn", () => {
      started = true;
      resolveSocket(socket);
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
