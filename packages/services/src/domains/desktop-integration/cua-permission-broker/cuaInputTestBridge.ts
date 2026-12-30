import { randomUUID } from "node:crypto";
import {
  HostResponseTypes,
  hostCuaDesktopResultSchema,
  type CuaInputTestCommand,
} from "@lcode/shared";
import type { CuaWindowReadResult } from "@lcode/lcode-cua/broker";
import type { ComputerUseRuntime } from "@lcode/lcode-cua";
import type { CuaParentPort } from "./cuaDesktopBridge.js";
import type { CuaPipSessionService } from "./cuaPipSession.js";
import { verifyIsolatedInput } from "./cuaInputDiagnostic.js";

export interface InputRequest {
  port: CuaParentPort;
  controller: AbortController;
  locale: CuaInputTestCommand["locale"];
  paste?: Pick<CuaPipSessionService, "publishLifecycle">;
}

export async function runInputDiagnostic(
  request: InputRequest,
  context: {
    pid: number;
    workspacePath: string;
    workspaceIdentity?: string;
    isCurrent: () => boolean;
  },
  createRuntime: () => ComputerUseRuntime,
): Promise<CuaWindowReadResult> {
  const testId = randomUUID();
  const { port, locale, controller } = request;
  const { signal } = controller;
  const pending = new Map<string, (ok: boolean, pasteAllowed?: boolean) => void>();
  const onMessage = ({ data }: { data: unknown }) => {
    const result = hostCuaDesktopResultSchema.safeParse(data);
    if (!result.success) return;
    const { requestId, ok, pasteAllowed } = result.data;
    // 测试编号是 Main 主动报告失焦/关闭的保留信号，单次操作另用关联号。
    if (requestId === testId && !ok) controller.abort();
    else pending.get(requestId)?.(ok, pasteAllowed);
  };
  const post = (step: CuaInputTestCommand["step"], requestId: string) => {
    port.postMessage({
      type: HostResponseTypes.CuaDesktopRequest,
      requestId,
      command: {
        kind: "input-test",
        testId,
        step,
        locale,
        canPaste: !!request.paste,
      } satisfies CuaInputTestCommand,
    });
  };
  let pasteAllowed = false;
  const check = (step: CuaInputTestCommand["step"]) =>
    new Promise<boolean>((resolve) => {
      if (signal.aborted || !context.isCurrent()) {
        resolve(false);
        return;
      }
      const id = randomUUID();
      const finish = (ok: boolean, allowed?: boolean) => {
        clearTimeout(timer);
        pending.delete(id);
        if (step === "open") pasteAllowed = ok && allowed === true;
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), step === "open" ? 60_000 : 3_000);
      pending.set(id, finish);
      try {
        post(step, id);
      } catch {
        finish(false);
      }
    });
  const abort = () => {
    for (const finish of pending.values()) finish(false);
    try {
      post("close", randomUUID());
    } catch (_closedPort) {
      // 连接已关闭时无法再投递请求，Main 在 Host 退出时销毁临时窗口。
    }
  };
  port.on("message", onMessage);
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (!(await check("open")) || signal.aborted || !context.isCurrent())
      return { ok: false, reason: "input-cancelled" };
    return await verifyIsolatedInput({
      ...context,
      runtime: createRuntime(),
      session: {
        title: "LCode-" + testId,
        signal,
        check,
        ...(pasteAllowed ? { paste: request.paste } : {}),
      },
    });
  } finally {
    port.off?.("message", onMessage);
    signal.removeEventListener("abort", abort);
    if (!signal.aborted) abort();
  }
}
