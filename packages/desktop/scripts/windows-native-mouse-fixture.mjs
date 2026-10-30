import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** 测试只使用物理屏幕坐标，不依赖 Node/libnut 进程继承的 DPI 感知上下文。 */
export async function startWindowsNativeMouse(t) {
  const script = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class PetFixtureMouse {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetPhysicalCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetPhysicalCursorPos(out Point point);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  public static Point Position() { Point point; GetPhysicalCursorPos(out point); return point; }
  public static long Target() { return GetAncestor(WindowFromPoint(Position()), 2).ToInt64(); }
  public static Point Apply(string action, int x, int y, long expected) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    if (action == "move" || action == "click" || action == "press") {
      SetPhysicalCursorPos(x, y);
    }
    if (expected != 0 && Target() != expected) {
      Point at = Position();
      throw new Exception("Native mouse target " + Target() + " differs from " + expected + " at " + at.X + "," + at.Y);
    }
    if (action == "press" || action == "click") mouse_event(2, 0, 0, 0, UIntPtr.Zero);
    if (action == "up" || action == "click") mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    return Position();
  }
}
'@
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
[void][PetFixtureMouse]::SetThreadDpiAwarenessContext([IntPtr](-4))
while ($line = [Console]::ReadLine()) {
  $command = $line | ConvertFrom-Json
  try {
    $point = [PetFixtureMouse]::Apply($command.action, $command.x, $command.y, $command.expected)
    [Console]::WriteLine((@{ x = $point.X; y = $point.Y } | ConvertTo-Json -Compress))
  } catch { [Console]::WriteLine((@{ error = $_.Exception.InnerException.Message } | ConvertTo-Json -Compress)) }
}
`;
  const child = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
  );
  const queue = [];
  const lines = createInterface({ input: child.stdout });
  let errors = "";
  child.stderr.on("data", (chunk) => {
    errors += chunk;
  });
  child.on("exit", (code) => {
    for (const request of queue.splice(0))
      request.reject(Error(`Native mouse fixture exited ${code}: ${errors}`));
  });
  const request = (command) =>
    new Promise((resolve, reject) => {
      queue.push({ resolve, reject });
      child.stdin.write(JSON.stringify(command) + "\n");
    });
  lines.on("line", (line) => {
    const next = queue.shift();
    try {
      const result = JSON.parse(line);
      if (result.error) next?.reject(Error(result.error));
      else next?.resolve(result);
    } catch (error) {
      next?.reject(error);
    }
  });
  const original = await request({ action: "position" });
  t.after(async () => {
    await request({ action: "up" });
    await request({ action: "move", ...original });
    child.stdin.end();
    lines.close();
  });
  return {
    move: (point) => request({ action: "move", ...point }),
    click: (point, expected) => request({ action: "click", ...point, expected }),
    press: (point, expected) => request({ action: "press", ...point, expected }),
    up: () => request({ action: "up" }),
  };
}
