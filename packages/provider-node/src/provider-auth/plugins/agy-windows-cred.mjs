import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { agyBridgeCacheRoot, findWindowsCsc } from "./agy-windows-mcp.mjs";

const execute = promisify(execFile);
const READ_TIMEOUT_MS = 5_000;

// 根因：上游 Windows 凭据读取每次都拉起 powershell.exe 并执行 Add-Type，
// PowerShell 5.1 会在每次调用时再启动 csc.exe 在 %TEMP% 动态编译临时 DLL，造成严重卡顿与杀软扫描风暴。
// 修复依据：按源码哈希预编译并持久化缓存一个极简控制台辅助程序（/target:exe + windowsHide: true，
// 既无黑框也绝不触发 GUI 子系统的 AppStarting 鼠标转圈），直接 P/Invoke advapi32!CredReadW 读取凭据。
export const windowsCredReaderSource = String.raw`using System;
using System.Runtime.InteropServices;
internal static class LCodeAgyCredRead {
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredRead(string target, int type, int flags, out IntPtr cred);

  [DllImport("advapi32.dll", EntryPoint = "CredFree")]
  private static extern void CredFree(IntPtr cred);

  private static int Main(string[] args) {
    try {
      string target = args.Length > 0 && !String.IsNullOrEmpty(args[0]) ? args[0] : "gemini:antigravity";
      IntPtr p = IntPtr.Zero;
      if (!CredRead(target, 1, 0, out p)) {
        int e = Marshal.GetLastWin32Error();
        Console.WriteLine(e == 1168 ? "MISSING" : "ERROR " + e);
        return 0;
      }
      try {
        int ptr = IntPtr.Size;
        int sizeAt = 8 + 2 * ptr + 8;
        int blobAt = sizeAt + 4;
        if (blobAt % ptr != 0) blobAt += ptr - (blobAt % ptr);
        int size = Marshal.ReadInt32(p, sizeAt);
        IntPtr blob = Marshal.ReadIntPtr(p, blobAt);
        byte[] bytes = new byte[size];
        if (size > 0) Marshal.Copy(blob, bytes, 0, size);
        Console.WriteLine("OK " + Convert.ToBase64String(bytes));
        return 0;
      } finally {
        CredFree(p);
      }
    } catch {
      return 1;
    }
  }
}
`;

export const WINDOWS_CRED_SOURCE_HASH = createHash("sha256")
  .update(windowsCredReaderSource)
  .digest("hex")
  .slice(0, 16);

async function hasNonEmptyFile(file) {
  try {
    return (await stat(file)).size > 0;
  } catch {
    return false;
  }
}

export async function buildWindowsAgyCredReader(
  folder,
  systemRoot = process.env.SystemRoot || process.env.WINDIR,
) {
  const compiler = await findWindowsCsc(systemRoot);
  if (!compiler) return null;
  await mkdir(folder, { recursive: true });
  const target = join(folder, "cred-read.exe");
  const stamp = `${process.pid}-${randomUUID().slice(0, 8)}`;
  const source = join(folder, `lcode-agy-cred-${stamp}.cs`);
  const tempTarget = join(folder, `cred-read-${stamp}.tmp.exe`);
  await writeFile(source, windowsCredReaderSource, { mode: 0o600 });
  try {
    await execute(
      compiler,
      ["/nologo", "/target:exe", "/optimize+", "/out:" + tempTarget, source],
      {
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 256 * 1024,
      },
    );
    await access(tempTarget);
    try {
      await rename(tempTarget, target);
    } catch (renameError) {
      if (!(await hasNonEmptyFile(target))) throw renameError;
    }
    return (await hasNonEmptyFile(target)) ? target : null;
  } catch {
    return null;
  } finally {
    await Promise.allSettled([rm(source, { force: true }), rm(tempTarget, { force: true })]);
  }
}

/** 独立于 nc.exe 的哈希目录缓存 cred-read.exe，避免污染 agy 的 PATH。 */
export async function ensureCachedWindowsAgyCredReader(options = {}) {
  const cacheRoot = options.cacheRoot ?? agyBridgeCacheRoot("win32");
  const folder = join(cacheRoot, `win-cred-${WINDOWS_CRED_SOURCE_HASH}`);
  const target = join(folder, "cred-read.exe");
  if (await hasNonEmptyFile(target)) return target;
  const built = await buildWindowsAgyCredReader(folder, options.systemRoot);
  if (built) return built;
  if (!options.cacheRoot) {
    const fallbackFolder = join(tmpdir(), `lcode-agy-win-cred-${WINDOWS_CRED_SOURCE_HASH}`);
    const fallbackTarget = join(fallbackFolder, "cred-read.exe");
    if (await hasNonEmptyFile(fallbackTarget)) return fallbackTarget;
    return buildWindowsAgyCredReader(fallbackFolder, options.systemRoot);
  }
  return null;
}

export function parseWindowsCredOutput(stdout) {
  const out = String(stdout ?? "")
    .trim()
    .split(/\r?\n/)
    .at(-1)
    ?.trim();
  if (!out) return { state: "unknown" };
  if (out === "MISSING") return { state: "missing" };
  if (!out.startsWith("OK ")) return { state: "unknown" };
  return { raw: Buffer.from(out.slice(3), "base64").toString("utf8") };
}

/** 返回 null 时表示快速助手不可用，由调用方透明降级至原 PowerShell 路径。 */
export function createWindowsAgySignInReader(options = {}) {
  let exePromise;
  let disabledUntil = 0;
  const resolveExe = async () => {
    if (Date.now() < disabledUntil) return null;
    if (!exePromise) {
      exePromise = (
        options.folder
          ? buildWindowsAgyCredReader(options.folder, options.systemRoot)
          : ensureCachedWindowsAgyCredReader(options)
      ).catch(() => null);
    }
    const exe = await exePromise;
    if (!exe) {
      exePromise = null;
      disabledUntil = Date.now() + 5 * 60_000;
      return null;
    }
    return exe;
  };

  return async ({ target = "gemini:antigravity", exec } = {}) => {
    const exe = await resolveExe();
    if (!exe) return null;
    try {
      const result = exec
        ? await exec(exe, [target])
        : await new Promise((resolve) => {
            execFile(
              exe,
              [target],
              {
                timeout: options.timeoutMs ?? READ_TIMEOUT_MS,
                windowsHide: true,
                maxBuffer: 1024 * 1024,
                encoding: "utf8",
              },
              (error, stdout) =>
                resolve({
                  code: error ? (typeof error.code === "number" ? error.code : -1) : 0,
                  stdout: String(stdout ?? ""),
                }),
            );
          });
      if (result.code !== 0) {
        // 目标可执行文件在运行期被移除时失效缓存并交由 PowerShell 降级，不中断主流程。
        if (!(await hasNonEmptyFile(exe))) exePromise = null;
        return null;
      }
      return parseWindowsCredOutput(result.stdout);
    } catch {
      return null;
    }
  };
}
