import { setTimeout as wait } from "node:timers/promises";
import { CuaHelperError } from "../../broker/broker-protocol.js";
import { InputReleaseError, mapXa11yError, producerError } from "./producer-errors.js";

export function supportsKeyPairs(sim) {
  return typeof sim.keyDown === "function" && typeof sim.keyUp === "function";
}

// 原生按下可能已生效，但在 Promise 返回前被取消或拒绝。必须在调用前登记，
// 只有明确未派发时才能撤销登记。每项仅在本动作的 finally 中逆序释放一次。
export async function withPressedInputs(sim, work) {
  const pending = [];
  async function down(device, name) {
    const press = device === "key" ? "keyDown" : "mouseDown";
    const release = device === "key" ? "keyUp" : "mouseUp";
    if (typeof sim[press] !== "function" || typeof sim[release] !== "function") {
      throw producerError("ACTION_UNAVAILABLE", "Paired input is unavailable");
    }
    pending.push({ release, name });
    try {
      await sim[press](name);
    } catch (error) {
      if (error?.possiblySent === false || error?.actionSent === false) pending.pop();
      throw error;
    }
  }
  try {
    return await work({
      keyDown: (key) => down("key", key),
      mouseDown: (button) => down("mouse", button),
    });
  } finally {
    await releasePending();
  }

  async function releasePending() {
    let keyboardFailed = false;
    let pointerFailed = false;
    for (const { release, name } of pending.reverse()) {
      try {
        await sim[release](name);
      } catch {
        if (release === "keyUp") keyboardFailed = true;
        else pointerFailed = true;
      }
    }
    if (pointerFailed || keyboardFailed) throw new InputReleaseError(keyboardFailed, pointerFailed);
  }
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
