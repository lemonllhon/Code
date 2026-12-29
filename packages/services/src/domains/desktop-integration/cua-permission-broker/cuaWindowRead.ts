import { randomUUID } from "node:crypto";
import type { ComputerUseRuntime, ComputerUseRuntimeContext } from "@lcode/lcode-cua";
import type { CuaWindowReadResult } from "@lcode/lcode-cua/broker";
import { findOfficialCuaFrameContentPair } from "@lcode/lcode-cua/frame-contract";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasWindowCapture(content: unknown, state: Record<string, unknown>, pid: number): boolean {
  // 截图失败时 Helper 仍可返回完整控件树，必须独立验证同次观察的帧、应用和有效栅格。
  const pair = findOfficialCuaFrameContentPair(content);
  if (!pair || typeof pair.image.data !== "string" || typeof pair.imageRef.text !== "string")
    return false;
  const ref: unknown = JSON.parse(pair.imageRef.text);
  if (
    !isRecord(ref) ||
    !isRecord(ref.appRef) ||
    ref.appRef.pid !== pid ||
    !isRecord(state.window) ||
    ref.appRef.window_id !== (state.window.window_id ?? undefined) ||
    ref.frameId !== state.frame_id ||
    ref.mimeType !== "image/png"
  )
    return false;
  const png = Buffer.from(pair.image.data, "base64");
  return (
    png.length >= 45 &&
    png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    png.toString("ascii", 12, 16) === "IHDR" &&
    png.toString("ascii", png.length - 8, png.length - 4) === "IEND" &&
    png.readUInt32BE(16) === ref.width &&
    png.readUInt32BE(20) === ref.height
  );
}

export async function probeDesktopWindow(
  runtime: ComputerUseRuntime,
  pid: number,
  workspacePath: string,
  workspaceIdentity?: string,
  probeWindowCapture = false,
): Promise<CuaWindowReadResult> {
  const context: ComputerUseRuntimeContext = {
    workspacePath,
    workspaceIdentity,
    workspaceKey: workspaceIdentity?.trim() || workspacePath,
    sessionId: randomUUID(),
    runtimeScope: "main",
  };
  try {
    // 已有本机进程身份。预先枚举窗口会增加一次受独立超时约束的往返；
    // 由 Helper 在一次观察中选择该进程的窗口并读取控件，避免两次查询间窗口切换。
    const result = await runtime.execute({
      toolName: "get_app_state",
      arguments: { app_ref: { pid }, include_screenshot: probeWindowCapture },
      context,
    });
    if (!isRecord(result)) return { ok: false, reason: "window-read-failed" };
    if (result.isError) {
      const block = Array.isArray(result.content) ? result.content[0] : undefined;
      if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
        const error: unknown = JSON.parse(block.text);
        if (isRecord(error) && error.code === "app_not_found") {
          return { ok: false, reason: "window-not-found" };
        }
      }
      return { ok: false, reason: "window-read-failed" };
    }
    const state = result.structuredContent;
    if (!isRecord(state) || !isRecord(state.app) || state.app.pid !== pid) {
      return { ok: false, reason: "window-read-failed" };
    }
    if (state.window === null) return { ok: false, reason: "window-not-found" };
    if (!isRecord(state.window)) return { ok: false, reason: "window-read-failed" };
    const capture = probeWindowCapture
      ? {
          capture: hasWindowCapture(result.content, state, pid)
            ? ("passed" as const)
            : ("failed" as const),
        }
      : {};
    if (!Array.isArray(state.elements) || state.elements.length === 0) {
      return { ok: false, reason: "window-read-failed", ...capture };
    }
    return { ok: true, ...capture };
  } catch {
    return { ok: false, reason: "window-read-failed" };
  } finally {
    try {
      await runtime.closeSession(context);
    } finally {
      await runtime.dispose();
    }
  }
}
