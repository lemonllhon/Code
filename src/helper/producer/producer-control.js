import { setTimeout as wait } from "node:timers/promises";
import { CuaHelperError } from "../../broker/broker-protocol.js";
import { InputReleaseError, mapXa11yError, producerError } from "./producer-errors.js";

export async function releasePressedInputs(sim, pressed, mousePressed = false) {
  // 原来的 failure ??= error 会被先到的取消错误占位，导致释放失败后仍报告停止成功。
  // 清理不受取消信号控制，先尝试释放所有输入，再将任何释放失败优先传给等待者。
  let pointerFailed = false;
  let keyboardFailed = false;
  if (mousePressed) {
    try {
      await sim.mouseUp("left");
    } catch {
      pointerFailed = true;
    }
  }
  for (const key of pressed.toReversed()) {
    try {
      await sim.keyUp(key);
    } catch {
      keyboardFailed = true;
    }
  }
  if (pointerFailed || keyboardFailed) throw new InputReleaseError(keyboardFailed, pointerFailed);
}

// 取消只能阻止尚未派发的步骤，不能推断原生层已经撤销收到的输入。
export function checkActive(context) {
  const { signal, deadlineAtMs } = context;
  const expired = signal?.reason?.name === "TimeoutError" || Date.now() >= deadlineAtMs;
  if (expired || signal?.aborted) {
    throw producerError(
      expired ? "TIMEOUT" : "CONTROL_STOPPED",
      expired ? "Action deadline exceeded" : "Action stopped",
      { actionSent: context.sent },
    );
  }
}

export async function invokeAction(context, work, fallbackCode = "INTERNAL") {
  checkActive(context);
  try {
    await work();
    context.sent = true;
  } catch (error) {
    // 剪贴板准备失败发生在快捷键发送之前，保留适配器给出的派发状态。
    if (error instanceof CuaHelperError) {
      if (error.possiblySent !== false) {
        error.possiblySent = true;
        error.retryable = false;
        context.sent = true;
      }
      throw error;
    }
    throw mapXa11yError(error, fallbackCode, true);
  }
}

export async function actionDelay(context, milliseconds, injectedDelay) {
  checkActive(context);
  const { signal } = context;
  try {
    if (!injectedDelay) {
      await wait(milliseconds, undefined, { signal });
    } else {
      // 自定义等待端口也必须可被中断，不能把清理按键的责任交给已取消的等待方。
      const cancelled = Promise.withResolvers();
      const onAbort = () => cancelled.resolve();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await Promise.race([injectedDelay(milliseconds), cancelled.promise]);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    }
  } finally {
    checkActive(context);
  }
}
