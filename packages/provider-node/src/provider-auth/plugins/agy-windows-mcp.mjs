import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

// 桌面 Host 的 execPath 是 Electron Helper；三平台都必须在 MCP 子进程显式启用 Node 模式。
export function agyMcpShell(runtime, script) {
  const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec ${quote(runtime)} ${quote(script)}\n`;
}

/** 生产模式按内容哈希跨 Worker 复用编译产物与脚本，避免每次冷启动重编与杀软反复查杀。 */
export function agyBridgeCacheRoot(
  platform = process.platform,
  env = process.env,
  home = homedir(),
) {
  if (platform === "win32") {
    return join(env.LOCALAPPDATA || join(home, ".lcode", "cache"), "lcode-agy-bridge");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Caches", "lcode-agy-bridge");
  }
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "lcode-agy-bridge");
}

export async function findWindowsCsc(systemRoot = process.env.SystemRoot || process.env.WINDIR) {
  const candidates = systemRoot
    ? ["Framework64", "Framework"].map((arch) =>
        join(systemRoot, "Microsoft.NET", arch, "v4.0.30319", "csc.exe"),
      )
    : [];
  for (const file of candidates) {
    try {
      await access(file);
      return file;
    } catch {}
  }
  return undefined;
}

// 根因：Windows 上 /target:winexe 的 nc.exe 与 GUI 子系统的 LCode.exe 均不进入 Win32 消息循环，
// 且 Process.Start 未传 STARTF_FORCEOFFFEEDBACK，导致每次启动 agy acp 均触发系统 AppStarting 鼠标转圈，
// 同时双线程管道拷贝增加了额外开销。
// 修复依据：入口立即 PeekMessageW 消除自身转圈反馈；改用 CreateProcessW 传 STARTF_FORCEOFFFEEDBACK |
// STARTF_USESTDHANDLES 与 CREATE_NO_WINDOW，直通继承 stdio 句柄并尽力绑定 Job Object 防止孤儿进程。
export const windowsMcpLauncherSource = String.raw`using System;
using System.Collections;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
internal static class LCodeAgyMcp {
  private const int STD_INPUT_HANDLE = -10;
  private const int STD_OUTPUT_HANDLE = -11;
  private const int STD_ERROR_HANDLE = -12;
  private const uint DUPLICATE_SAME_ACCESS = 0x00000002;
  private const int STARTF_USESHOWWINDOW = 0x00000001;
  private const int STARTF_FORCEOFFFEEDBACK = 0x00000080;
  private const int STARTF_USESTDHANDLES = 0x00000100;
  private const short SW_HIDE = 0;
  private const uint CREATE_SUSPENDED = 0x00000004;
  private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
  private const uint CREATE_NO_WINDOW = 0x08000000;
  private const uint INFINITE = 0xFFFFFFFF;
  private const int JobObjectExtendedLimitInformation = 9;
  private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSG {
    public IntPtr hwnd;
    public uint message;
    public UIntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public POINT pt;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct STARTUPINFO {
    public int cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
    public int dwX;
    public int dwY;
    public int dwXSize;
    public int dwYSize;
    public int dwXCountChars;
    public int dwYCountChars;
    public int dwFillAttribute;
    public int dwFlags;
    public short wShowWindow;
    public short cbReserved2;
    public IntPtr lpReserved2;
    public IntPtr hStdInput;
    public IntPtr hStdOutput;
    public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct PROCESS_INFORMATION {
    public IntPtr hProcess;
    public IntPtr hThread;
    public int dwProcessId;
    public int dwThreadId;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct IO_COUNTERS {
    public ulong ReadOperationCount;
    public ulong WriteOperationCount;
    public ulong OtherOperationCount;
    public ulong ReadTransferCount;
    public ulong WriteTransferCount;
    public ulong OtherTransferCount;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern bool PeekMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr GetStdHandle(int nStdHandle);

  [DllImport("kernel32.dll")]
  private static extern IntPtr GetCurrentProcess();

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool DuplicateHandle(
    IntPtr hSourceProcessHandle, IntPtr hSourceHandle, IntPtr hTargetProcessHandle,
    out IntPtr lpTargetHandle, uint dwDesiredAccess, bool bInheritHandle, uint dwOptions);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr hObject);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CreateProcessW(
    string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes,
    IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment,
    string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern uint ResumeThread(IntPtr hThread);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool SetInformationJobObject(
    IntPtr hJob, int infoType, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, uint cbJobObjectInfoLength);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

  private static string QuoteArg(string value) {
    var sb = new StringBuilder();
    sb.Append('"');
    int backslashes = 0;
    for (int i = 0; i < value.Length; i++) {
      char c = value[i];
      if (c == '\\') {
        backslashes++;
      } else if (c == '"') {
        sb.Append('\\', backslashes * 2 + 1);
        sb.Append('"');
        backslashes = 0;
      } else {
        if (backslashes > 0) {
          sb.Append('\\', backslashes);
          backslashes = 0;
        }
        sb.Append(c);
      }
    }
    if (backslashes > 0) sb.Append('\\', backslashes * 2);
    sb.Append('"');
    return sb.ToString();
  }

  private static IntPtr DuplicateInheritable(IntPtr currentProc, IntPtr handle, out bool duplicated) {
    duplicated = false;
    if (handle == IntPtr.Zero || handle == new IntPtr(-1)) return IntPtr.Zero;
    IntPtr target;
    if (DuplicateHandle(currentProc, handle, currentProc, out target, 0, true, DUPLICATE_SAME_ACCESS)) {
      duplicated = true;
      return target;
    }
    return handle;
  }

  private static IntPtr BuildEnvironmentBlock() {
    var map = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    foreach (DictionaryEntry entry in Environment.GetEnvironmentVariables()) {
      string key = entry.Key as string;
      string val = entry.Value as string;
      if (String.IsNullOrEmpty(key) || key.IndexOf('=') >= 0 || key.IndexOf('\0') >= 0) continue;
      map[key] = val == null ? "" : val.Replace("\0", "");
    }
    // utilityProcess 不保证继承此变量；否则 Electron 会按桌面程序启动，MCP 的 stdio 无应答。
    map["ELECTRON_RUN_AS_NODE"] = "1";
    var sb = new StringBuilder();
    foreach (var kv in map) {
      sb.Append(kv.Key).Append('=').Append(kv.Value).Append('\0');
    }
    sb.Append('\0');
    char[] chars = sb.ToString().ToCharArray();
    IntPtr ptr = Marshal.AllocHGlobal(chars.Length * 2);
    Marshal.Copy(chars, 0, ptr, chars.Length);
    return ptr;
  }

  private static IntPtr AttachKillOnCloseJob(IntPtr hProcess) {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return IntPtr.Zero;
    var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    uint size = (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, size)
        || !AssignProcessToJobObject(job, hProcess)) {
      CloseHandle(job);
      return IntPtr.Zero;
    }
    return job;
  }

  private static int Main() {
    try {
      MSG msg;
      PeekMessageW(out msg, IntPtr.Zero, 0, 0, 0);
      string node = Environment.GetEnvironmentVariable("LCODE_AGY_MCP_NODE");
      string script = Environment.GetEnvironmentVariable("LCODE_AGY_MCP_SERVER");
      if (String.IsNullOrEmpty(node) || String.IsNullOrEmpty(script)) return 2;

      IntPtr currentProc = GetCurrentProcess();
      bool dupIn, dupOut, dupErr;
      IntPtr hIn = DuplicateInheritable(currentProc, GetStdHandle(STD_INPUT_HANDLE), out dupIn);
      IntPtr hOut = DuplicateInheritable(currentProc, GetStdHandle(STD_OUTPUT_HANDLE), out dupOut);
      IntPtr hErr = DuplicateInheritable(currentProc, GetStdHandle(STD_ERROR_HANDLE), out dupErr);
      IntPtr envPtr = IntPtr.Zero;
      IntPtr job = IntPtr.Zero;
      var pi = new PROCESS_INFORMATION();

      try {
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.dwFlags = STARTF_USESHOWWINDOW | STARTF_FORCEOFFFEEDBACK | STARTF_USESTDHANDLES;
        si.wShowWindow = SW_HIDE;
        si.hStdInput = hIn;
        si.hStdOutput = hOut;
        si.hStdError = hErr;

        var cmd = new StringBuilder(QuoteArg(node) + " " + QuoteArg(script));
        envPtr = BuildEnvironmentBlock();
        uint flags = CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED;
        if (!CreateProcessW(node, cmd, IntPtr.Zero, IntPtr.Zero, true, flags, envPtr, null, ref si, out pi)) {
          return 1;
        }

        if (dupIn) { CloseHandle(hIn); dupIn = false; }
        if (dupOut) { CloseHandle(hOut); dupOut = false; }
        if (dupErr) { CloseHandle(hErr); dupErr = false; }

        job = AttachKillOnCloseJob(pi.hProcess);
        ResumeThread(pi.hThread);
        CloseHandle(pi.hThread);
        pi.hThread = IntPtr.Zero;

        WaitForSingleObject(pi.hProcess, INFINITE);
        uint exitCode;
        return GetExitCodeProcess(pi.hProcess, out exitCode) ? (int)exitCode : 0;
      } finally {
        if (envPtr != IntPtr.Zero) Marshal.FreeHGlobal(envPtr);
        if (dupIn) CloseHandle(hIn);
        if (dupOut) CloseHandle(hOut);
        if (dupErr) CloseHandle(hErr);
        if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
        if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
        if (job != IntPtr.Zero) CloseHandle(job);
      }
    } catch {
      return 1;
    }
  }
}
`;

export const WINDOWS_MCP_SOURCE_HASH = createHash("sha256")
  .update(windowsMcpLauncherSource)
  .digest("hex")
  .slice(0, 16);

async function hasNonEmptyFile(file) {
  try {
    return (await stat(file)).size > 0;
  } catch {
    return false;
  }
}

export async function buildWindowsAgyMcp(
  folder,
  systemRoot = process.env.SystemRoot || process.env.WINDIR,
) {
  const compiler = await findWindowsCsc(systemRoot);
  if (!compiler)
    throw Object.assign(new Error("OAUTH_AGY_BRIDGE_REQUIRED"), {
      code: "OAUTH_AGY_BRIDGE_REQUIRED",
    });
  await mkdir(folder, { recursive: true });
  const target = join(folder, "nc.exe");
  const stamp = `${process.pid}-${randomUUID().slice(0, 8)}`;
  const source = join(folder, `lcode-agy-mcp-${stamp}.cs`);
  const tempTarget = join(folder, `nc-${stamp}.tmp.exe`);
  await writeFile(source, windowsMcpLauncherSource, { mode: 0o600 });
  try {
    await execute(
      compiler,
      ["/nologo", "/target:winexe", "/optimize+", "/out:" + tempTarget, source],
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
      // 并发 Worker 同时编译同一哈希目录时，若已有非空目标则安全复用。
      if (!(await hasNonEmptyFile(target))) throw renameError;
    }
    await access(target);
  } catch {
    throw new Error(
      "Could not build the local agy Windows MCP bridge with the system .NET Framework compiler",
    );
  } finally {
    await Promise.allSettled([rm(source, { force: true }), rm(tempTarget, { force: true })]);
  }
  return folder;
}

/** 生产模式按内容哈希持久化缓存 nc.exe（独立目录仅含 nc.exe），避免随 Worker 空闲回收反复编译。 */
export async function ensureCachedWindowsAgyMcp(options = {}) {
  const cacheRoot = options.cacheRoot ?? agyBridgeCacheRoot("win32");
  const folder = join(cacheRoot, `win-mcp-${WINDOWS_MCP_SOURCE_HASH}`);
  const target = join(folder, "nc.exe");
  if (await hasNonEmptyFile(target)) return folder;
  try {
    return await buildWindowsAgyMcp(folder, options.systemRoot);
  } catch (error) {
    if (error?.code === "OAUTH_AGY_BRIDGE_REQUIRED") throw error;
    // 若用户数据目录不可写，回退至系统临时目录的同类哈希路径。
    if (!options.cacheRoot) {
      const fallbackFolder = join(tmpdir(), `lcode-agy-win-mcp-${WINDOWS_MCP_SOURCE_HASH}`);
      if (await hasNonEmptyFile(join(fallbackFolder, "nc.exe"))) return fallbackFolder;
      return buildWindowsAgyMcp(fallbackFolder, options.systemRoot);
    }
    throw error;
  }
}
