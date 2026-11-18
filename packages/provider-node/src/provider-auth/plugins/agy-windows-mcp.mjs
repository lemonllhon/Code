import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

// 桌面 Host 的 execPath 是 Electron Helper；三平台都必须在 MCP 子进程显式启用 Node 模式。
export function agyMcpShell(runtime, script) {
  const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec ${quote(runtime)} ${quote(script)}\n`;
}
// agy 只会启动 nc.exe，Node Worker 无法使用上游 Bun 编译入口或 nc.cmd；用系统编译器生成私有无窗口启动桥。
const launcher = String.raw`using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;
internal static class LCodeAgyMcp {
  private static string Quote(string value) {
    return "\"" + value + "\"";
  }
  private static void Pump(Stream input, Stream output) {
    var buffer = new byte[8192];
    int length;
    while ((length = input.Read(buffer, 0, buffer.Length)) > 0) {
      output.Write(buffer, 0, length);
      output.Flush();
    }
  }
  private static int Main() {
    try {
      var node = Environment.GetEnvironmentVariable("LCODE_AGY_MCP_NODE");
      var script = Environment.GetEnvironmentVariable("LCODE_AGY_MCP_SERVER");
      if (String.IsNullOrEmpty(node) || String.IsNullOrEmpty(script)) return 2;
      var info = new ProcessStartInfo(node, Quote(script));
      info.UseShellExecute = false;
      info.CreateNoWindow = true;
      info.RedirectStandardInput = true;
      info.RedirectStandardOutput = true;
      info.RedirectStandardError = true;
      // utilityProcess 不保证继承此变量；否则 Electron 会按桌面程序启动，MCP 的 stdio 无应答。
      info.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
      using (var child = Process.Start(info)) {
        Task.Factory.StartNew(() => {
          try { Pump(Console.OpenStandardInput(), child.StandardInput.BaseStream); }
          catch (IOException) {} finally { try { child.StandardInput.Close(); } catch (IOException) {} }
        });
        var output = Task.Factory.StartNew(() => Pump(child.StandardOutput.BaseStream, Console.OpenStandardOutput()));
        var errors = Task.Factory.StartNew(() => Pump(child.StandardError.BaseStream, Console.OpenStandardError()));
        child.WaitForExit();
        Task.WaitAll(output, errors);
        return child.ExitCode;
      }
    } catch { return 1; }
  }
}
`;

export async function buildWindowsAgyMcp(
  folder,
  systemRoot = process.env.SystemRoot || process.env.WINDIR,
) {
  const candidates = systemRoot
    ? ["Framework64", "Framework"].map((arch) =>
        join(systemRoot, "Microsoft.NET", arch, "v4.0.30319", "csc.exe"),
      )
    : [];
  let compiler;
  for (const file of candidates) {
    try {
      await access(file);
      compiler = file;
      break;
    } catch {}
  }
  if (!compiler)
    throw Object.assign(new Error("OAUTH_AGY_BRIDGE_REQUIRED"), {
      code: "OAUTH_AGY_BRIDGE_REQUIRED",
    });
  const source = join(folder, "lcode-agy-mcp.cs");
  const target = join(folder, "nc.exe");
  await writeFile(source, launcher, { mode: 0o600 });
  try {
    await execute(compiler, ["/nologo", "/target:winexe", "/optimize+", "/out:" + target, source], {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 256 * 1024,
    });
    await access(target);
  } catch {
    throw new Error(
      "Could not build the local agy Windows MCP bridge with the system .NET Framework compiler",
    );
  }
  return folder;
}
