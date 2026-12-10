import { randomUUID } from "node:crypto";
import type { ComputerUseRuntime, ComputerUseRuntimeContext } from "@lcode/lcode-cua";
import type { CuaWindowReadResult } from "@lcode/lcode-cua/broker";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function probeDesktopWindow(
  runtime: ComputerUseRuntime,
  pid: number,
  workspacePath: string,
  workspaceIdentity?: string,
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
      arguments: { app_ref: { pid }, include_screenshot: false },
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
    if (!isRecord(state.window) || !Array.isArray(state.elements) || state.elements.length === 0) {
      return { ok: false, reason: "window-read-failed" };
    }
    return { ok: true };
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
