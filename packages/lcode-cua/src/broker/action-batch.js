// 阶段 3 极速桌面执行批处理器：单次调用按序执行多步 CUA 动作，支持步间窗口核验、
// 语义/沉降等待、屏幕视觉事件发射，以及异常/中断时精确中止后续步骤（零重放、保 possibly_sent）。
import { setTimeout as sleep } from "node:timers/promises";

const MAX_BATCH_STEPS = 16;
const ALLOWED_STEP_METHODS = new Set([
  "left_click",
  "left_click_drag",
  "scroll",
  "type",
  "set_value",
  "select_text",
  "key",
  "perform_action",
  "paste",
  "wait_settled",
  "highlight_screen",
  "show_guide",
  "clear_overlay",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseErrorEnvelope(result) {
  if (!isRecord(result) || result.isError !== true) return null;
  const text = Array.isArray(result.content)
    ? result.content.map((b) => (isRecord(b) && typeof b.text === "string" ? b.text : "")).join(" ")
    : "";
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch (_nonJsonErrorText) {
    // 非 JSON 文本错误按通用失败信封处理。
    void _nonJsonErrorText;
  }
  if (isRecord(parsed)) {
    return {
      code: typeof parsed.code === "string" ? parsed.code : "INTERNAL",
      message: typeof parsed.message === "string" ? parsed.message : text || "Step failed",
      actionSent: parsed.action_sent === true,
      dispatchStatus:
        typeof parsed.dispatch_status === "string"
          ? parsed.dispatch_status
          : parsed.action_sent === true
            ? "possibly_sent"
            : "not_sent",
    };
  }
  return {
    code: "INTERNAL",
    message: text || "Step failed",
    actionSent: false,
    dispatchStatus: "not_sent",
  };
}

async function runWaitSettledStep(runtime, context, args, signal) {
  const timeoutMs = Math.max(
    100,
    Math.min(5_000, Number.isFinite(args?.timeoutMs) ? Math.round(args.timeoutMs) : 1_200),
  );
  const pollMs = Math.max(
    60,
    Math.min(500, Number.isFinite(args?.pollMs) ? Math.round(args.pollMs) : 180),
  );
  const appRef = isRecord(args?.app_ref) ? args.app_ref : undefined;
  if (!appRef) {
    await sleep(Math.min(timeoutMs, 350), undefined, { signal }).catch(() => undefined);
    return { ok: true, settled: true, polls: 0 };
  }
  const deadline = Date.now() + timeoutMs;
  let lastDigest = null;
  let stableCount = 0;
  let polls = 0;
  while (Date.now() < deadline && !signal?.aborted) {
    polls += 1;
    const stateRes = await runtime.execute({
      toolName: "get_app_state",
      arguments: {
        app_ref: appRef,
        include_screenshot: false,
        tree_shown_to_model: false,
      },
      context,
      signal,
    });
    if (signal?.aborted) return { ok: false, aborted: true, polls };
    const sc = isRecord(stateRes?.structuredContent) ? stateRes.structuredContent : null;
    const elements = Array.isArray(sc?.elements) ? sc.elements : [];
    const waitFor = typeof args?.waitFor === "string" ? args.waitFor.trim().toLowerCase() : "";
    const waitGone = typeof args?.waitGone === "string" ? args.waitGone.trim().toLowerCase() : "";
    if (waitFor) {
      const matched = elements.some(
        (el) =>
          isRecord(el) &&
          el.visible !== false &&
          typeof el.name === "string" &&
          el.name.toLowerCase().includes(waitFor),
      );
      if (matched) return { ok: true, settled: true, reason: "wait_for_matched", polls };
    } else if (waitGone) {
      const stillPresent = elements.some(
        (el) =>
          isRecord(el) &&
          el.visible !== false &&
          typeof el.name === "string" &&
          el.name.toLowerCase().includes(waitGone),
      );
      if (!stillPresent) return { ok: true, settled: true, reason: "wait_gone_matched", polls };
    } else {
      // 无显式条件时连续两次控件摘要一致即判定沉降完成，无需盲等完整 timeout。
      const digest = JSON.stringify(
        elements.slice(0, 40).map((e) => [e?.role, e?.name, e?.value, e?.focused]),
      );
      if (digest === lastDigest) {
        stableCount += 1;
        if (stableCount >= 1) return { ok: true, settled: true, reason: "ui_settled", polls };
      } else {
        lastDigest = digest;
        stableCount = 0;
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining), undefined, { signal }).catch(() => undefined);
  }
  return { ok: true, settled: false, reason: "timeout", polls };
}

/**
 * 流水线执行多步 CUA 动作批：
 * - 每步开始前复核 abort 信号与可选前台窗口约束；
 * - 对任意步骤发射 onVisualAction 以便屏幕点击穿透视觉层同步展示；
 * - 任一步失败或中断立即停止剩余步骤，返回精确完成步数与 possibly_sent 状态。
 */
export async function executeActionBatch(params) {
  const { runtime, context, steps, signal, onVisualAction, onStepProgress, verifyWindow } =
    params ?? {};
  if (!runtime || typeof runtime.execute !== "function") {
    throw new Error("executeActionBatch requires a valid ComputerUseRuntime");
  }
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_BATCH_STEPS) {
    throw new Error(`Action batch requires 1..${MAX_BATCH_STEPS} steps`);
  }

  const results = [];
  for (let i = 0; i < steps.length; i += 1) {
    if (signal?.aborted) {
      return {
        ok: false,
        aborted: true,
        completedSteps: i,
        totalSteps: steps.length,
        failedStepIndex: i,
        actionSent: false,
        dispatchStatus: "not_sent",
        results,
      };
    }
    const step = steps[i];
    const method = isRecord(step) && typeof step.method === "string" ? step.method.trim() : "";
    const args = isRecord(step?.args) ? step.args : {};
    if (!ALLOWED_STEP_METHODS.has(method)) {
      return {
        ok: false,
        aborted: false,
        completedSteps: i,
        totalSteps: steps.length,
        failedStepIndex: i,
        errorCode: "INVALID_STEP",
        errorMessage: `Disallowed batch step method: ${method || "(empty)"}`,
        actionSent: false,
        dispatchStatus: "not_sent",
        results,
      };
    }

    if (
      typeof verifyWindow === "function" &&
      method !== "wait_settled" &&
      method !== "clear_overlay"
    ) {
      const stillValid = await verifyWindow(step, i).catch(() => false);
      if (!stillValid) {
        return {
          ok: false,
          aborted: false,
          completedSteps: i,
          totalSteps: steps.length,
          failedStepIndex: i,
          errorCode: "WINDOW_CHANGED",
          errorMessage: "Target window changed before step execution",
          actionSent: false,
          dispatchStatus: "not_sent",
          results,
        };
      }
    }

    onStepProgress?.({ index: i, total: steps.length, method });
    onVisualAction?.({ toolName: method, arguments: args, context });

    if (method === "highlight_screen" || method === "show_guide" || method === "clear_overlay") {
      results.push({ index: i, method, ok: true, visualOnly: true });
      continue;
    }

    if (method === "wait_settled") {
      const settle = await runWaitSettledStep(runtime, context, args, signal);
      results.push({ index: i, method, ...settle });
      if (settle.aborted) {
        return {
          ok: false,
          aborted: true,
          completedSteps: i,
          totalSteps: steps.length,
          failedStepIndex: i,
          actionSent: false,
          dispatchStatus: "not_sent",
          results,
        };
      }
      continue;
    }

    const res = await runtime.execute({
      toolName: method,
      arguments: args,
      context,
      signal,
    });
    const err = parseErrorEnvelope(res);
    if (err) {
      results.push({ index: i, method, ok: false, error: err });
      return {
        ok: false,
        aborted: Boolean(signal?.aborted),
        completedSteps: i,
        totalSteps: steps.length,
        failedStepIndex: i,
        errorCode: err.code,
        errorMessage: err.message,
        actionSent: err.actionSent,
        dispatchStatus: err.dispatchStatus,
        results,
      };
    }
    results.push({ index: i, method, ok: true, result: res });
  }

  return {
    ok: true,
    aborted: false,
    completedSteps: steps.length,
    totalSteps: steps.length,
    actionSent: true,
    dispatchStatus: "sent",
    results,
  };
}
