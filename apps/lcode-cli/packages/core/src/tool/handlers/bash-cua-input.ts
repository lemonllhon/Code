import { CoreErrorType, createCoreError } from "@lcode/contracts";
import { cuaTurnGate, localCuaOwner } from "../../mcp/cua-takeover.js";
import { resolveWorkspacePath } from "../path-policy.js";
import type { ToolExecutionContext } from "../types.js";

const maxScriptBytes = 128 * 1024;
const powershell = /(?:^|[\n;&|])\s*(?:powershell|pwsh)(?:\.exe)?\s+([^\r\n;&|]*)/giu;

// 事故中的临时脚本仅按下 Alt 就切换前台，跳过了 Helper 的 finally 和接管。
// 仅识别明确的按下标志，不阻止松键、纯移动、声明或不相关的开发命令。
function hasNativeDown(code: string) {
  const keyboard = /::keybd_event\s*\(\s*[^,()\n]+,\s*[^,()\n]+,\s*(0x[\da-f]+|\d+)\s*,/giu;
  const pointer = /::mouse_event\s*\(\s*(0x[\da-f]+|\d+)\s*,/giu;
  for (const [, flags] of code.matchAll(keyboard)) if ((Number(flags) & 2) === 0) return true;
  for (const [, flags] of code.matchAll(pointer)) if ((Number(flags) & 0xaa) !== 0) return true;
  return false;
}

async function localScriptHasDown(args: string, context: ToolExecutionContext) {
  const fs = context.fileSystemPort;
  const file = /(?:^|\s)-file\s+(?:"([^"]+)"|'([^']+)'|([^\s"']+))/iu.exec(args);
  const inputPath = file?.[1] ?? file?.[2] ?? file?.[3];
  if (!fs || !inputPath || !/\.ps1$/iu.test(inputPath) || /^(?:[\\/]{2})|[$%\x60]/u.test(inputPath))
    return false;
  try {
    const path = resolveWorkspacePath({
      inputPath,
      operation: "read",
      workingDirectory: context.workingDirectory,
      workspaceRoot: context.workspaceRoot,
    });
    if (/^[\\/]{2}/u.test(path)) return false;
    const opts = { signal: context.abortSignal };
    const stat = await fs.stat({ path }, opts);
    if (stat.kind !== "file" || stat.sizeBytes > maxScriptBytes) return false;
    const read = await fs.readTextFile({ path, maxBytes: maxScriptBytes }, opts);
    return !read.truncated && hasNativeDown(read.content);
  } catch {
    context.abortSignal?.throwIfAborted();
    // 无法读取时沿用 Bash 自身的准入与错误处理，不记录脚本正文。
    return false;
  }
}

export async function assertManagedCuaInput(command: string, context: ToolExecutionContext) {
  const owner = localCuaOwner(context);
  if (!owner || !cuaTurnGate.hasUsedComputer(owner)) return;
  for (const [, args] of command.matchAll(powershell)) {
    if (hasNativeDown(command) || (await localScriptHasDown(args ?? "", context))) {
      throw createCoreError(
        CoreErrorType.ToolExecutionFailed,
        'Unmanaged key or mouse down during Computer Use. Use the bound app.pressKey(chord), app.click(index, {strategy:"event"}) or app.clickAndType(index, text) so stop can release input. Respect manual takeover and do not replay uncertain actions.',
        { context: { toolName: "Bash", toolCallId: context.toolCallId }, recoverable: true },
      );
    }
  }
}
