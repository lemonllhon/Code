import { randomUUID } from "node:crypto";
import type { ComputerUseRuntime, ComputerUseRuntimeContext } from "@lcode/lcode-cua";
import type { CuaWindowReadResult } from "@lcode/lcode-cua/broker";
import { CUA_DIAGNOSTIC_PASTE, CUA_DIAGNOSTIC_TEXT, type CuaInputTestCommand } from "@lcode/shared";
import type { CuaPipSessionService } from "./cuaPipSession.js";

type Step = Exclude<CuaInputTestCommand["step"], "open" | "close">;
export interface InputTestSession {
  title: string;
  signal: AbortSignal;
  check(step: Step): Promise<boolean>;
  paste?: Pick<CuaPipSessionService, "publishLifecycle">;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function required(ok: unknown): asserts ok {
  if (!ok) throw new Error("Input diagnostic not verified");
}

export async function verifyIsolatedInput({
  runtime,
  session,
  pid,
  workspacePath,
  workspaceIdentity,
  isCurrent,
}: {
  runtime: ComputerUseRuntime;
  session: InputTestSession;
  pid: number;
  workspacePath: string;
  workspaceIdentity?: string;
  isCurrent: () => boolean;
}): Promise<CuaWindowReadResult> {
  const sessionId = randomUUID(),
    turnId = randomUUID();
  const context: ComputerUseRuntimeContext = {
    workspacePath,
    workspaceIdentity,
    workspaceKey: workspaceIdentity?.trim() || workspacePath,
    runtimeScope: "main",
    clientMode: "desktop-continuous",
    deliveryKind: "desktop-continuous",
    sessionId,
    turnId,
    requireForeground: true,
  };
  const input: NonNullable<CuaWindowReadResult["input"]> = {};
  const { signal } = session;
  let sent = false;
  let stopResult: Promise<boolean> | undefined;
  const stop = () =>
    (stopResult ??= runtime
      .execute({ toolName: "stop_computer_control", arguments: {}, context })
      .then(
        (r) =>
          record(r) &&
          !r.isError &&
          record(r.structuredContent) &&
          r.structuredContent.stopped === true,
      )
      .catch(() => false));
  const abort = () => {
    if (sent) void stop();
  };
  signal.addEventListener("abort", abort, { once: true });
  function current() {
    signal.throwIfAborted();
    required(isCurrent());
  }
  async function call(toolName: string, args: Record<string, unknown>) {
    current();
    const result = await runtime.execute({ toolName, context, arguments: args, signal });
    current();
    required(record(result) && !result.isError);
    return result.structuredContent;
  }
  async function check(step: Step) {
    current();
    required(await session.check(step));
    current();
  }
  let keyboard: Promise<boolean> | undefined;
  let lifecycle = false;
  let waitingForRelease = false;
  try {
    const windows = await call("list_windows", { app_ref: { pid } });
    required(Array.isArray(windows));
    const matches = windows.filter((w) => record(w) && w.title === session.title);
    const window_id: unknown = matches[0]?.window_id;
    // 诊断窗口与正常窗口属于同一进程。缺少可复核编号时禁止降级到进程级键鼠输入。
    required(matches.length === 1 && Number.isSafeInteger(window_id));
    const app_ref = { pid, window_id };
    const state = await call("get_app_state", {
      app_ref,
      disable_diffing: true,
      include_screenshot: false,
    });
    required(
      record(state) &&
        record(state.app) &&
        state.app.pid === pid &&
        record(state.window) &&
        state.window.title === session.title &&
        state.window.window_id === window_id &&
        Array.isArray(state.elements),
    );
    const fields = state.elements.filter(
      (e) => record(e) && e.editable === true && e.name === session.title,
    );
    const target: unknown = fields[0]?.index;
    required(fields.length === 1 && Number.isSafeInteger(target));

    const dispatch = async (
      tool: string,
      args: Record<string, unknown>,
      step: "pointer" | "text" | "paste",
    ) => {
      const name = step === "paste" ? "richPaste" : step;
      input[name] = "failed";
      await check("ready");
      sent = true;
      const result = await call(tool, { app_ref, ...args });
      required(record(result) && result.action_sent === true);
      await check(step);
      input[name] = "passed";
    };
    await dispatch("left_click", { target, strategy: "event" }, "pointer");
    await dispatch("type", { target, text: CUA_DIAGNOSTIC_TEXT, strategy: "event" }, "text");
    if (session.paste) {
      lifecycle = true;
      await session.paste.publishLifecycle({
        kind: "turn-started",
        sessionId,
        turnId,
        sequenceNumber: 1,
      });
      await dispatch(
        "paste",
        {
          target: { type: "element", index: target },
          format: "html",
          text: "<b>" + CUA_DIAGNOSTIC_PASTE + "</b>",
        },
        "paste",
      );
    }

    input.keyboard = "failed";
    input.interrupt = "failed";
    await check("ready");
    // 等待测试窗口的真实 keydown，再走受管 stop。自然结束、超时、断连都不能当成中断成功。
    current();
    keyboard = runtime
      .execute({
        toolName: "key",
        context,
        signal,
        arguments: { app_ref, text: "ArrowLeft", hold_seconds: 4 },
      })
      .then((result) => {
        if (!record(result) || result.isError !== true || !Array.isArray(result.content))
          return false;
        const block: unknown = result.content[0];
        if (!record(block) || block.type !== "text" || typeof block.text !== "string") return false;
        const receipt: unknown = JSON.parse(block.text);
        return (
          record(receipt) &&
          receipt.code === "controller_busy" &&
          receipt.dispatch_status === "possibly_sent" &&
          receipt.retryable === false
        );
      })
      .catch(() => false);
    await check("down");
    waitingForRelease = true;
    required(await stop());
    const interrupted = await keyboard;
    await check("up");
    waitingForRelease = false;
    required(interrupted);
    input.keyboard = "passed";
    input.interrupt = "passed";
    return { ok: true, input };
  } catch {
    const released = !sent || (await stop());
    if (keyboard) await keyboard;
    const cancelled = signal.aborted || !isCurrent();
    return {
      ok: false,
      input,
      reason:
        !released || waitingForRelease
          ? "release-unconfirmed"
          : cancelled
            ? "input-cancelled"
            : "input-failed",
    };
  } finally {
    signal.removeEventListener("abort", abort);
    try {
      if (lifecycle)
        await session.paste?.publishLifecycle({
          kind: "session-closed",
          sessionId,
          sequenceNumber: 2,
        });
    } finally {
      try {
        await runtime.closeSession(context);
      } finally {
        await runtime.dispose();
      }
    }
  }
}
