// 聚合阶段 2 视觉覆盖层与阶段 4 原生瞬借指针增强，保持 runtime.js 聚焦协议与权限主干。
import { createNativeCuaHelperV2Client } from "./native-helper-v2.js";
import { createOverlayEmitter } from "./overlay-emitter.js";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isLocalDesktop(context) {
  return (
    !context?.remoteSessionId &&
    context?.clientMode === "desktop-continuous" &&
    context.deliveryKind === "desktop-continuous"
  );
}

function confirmedDispatch(result, requireReceipt) {
  // 旧版回执直接放在顶层。未派发、结果不确定时既不画成功动作，也不采信附带的新位置。
  const status = result?.structuredContent ?? result;
  return (
    Array.isArray(result?.content) &&
    !result.isError &&
    (requireReceipt ? status.action_sent === true : status.action_sent !== false) &&
    !["not_sent", "possibly_sent"].includes(status.dispatch_status)
  );
}

export function createRuntimeV2Bridge(options = {}) {
  const env = isPlainObject(options?.env) ? options.env : process.env;
  const onVisualAction =
    typeof options?.onVisualAction === "function" ? options.onVisualAction : undefined;
  const overlay = createOverlayEmitter({
    socketPath: options?.overlaySocketPath ?? env?.LCODE_CUA_OVERLAY_SOCKET,
    token: options?.overlayToken ?? env?.LCODE_CUA_OVERLAY_TOKEN,
  });
  const nativeV2 =
    options?.nativeV2Client ??
    createNativeCuaHelperV2Client({
      binaryPath: options?.nativeHelperV2BinaryPath ?? env?.LCODE_CUA_NATIVE_BINARY_PATH,
    });
  function interrupt(context) {
    overlay.clearSession(context);
    overlay.handleVisualOnlyTool("clear_overlay", {}, context);
  }
  return {
    handleVisualOnlyTool: (toolName, args, context) =>
      overlay.handleVisualOnlyTool(toolName, args, context, onVisualAction),
    async beforeAndRun(toolName, args, context, runAction, signal) {
      const local = isLocalDesktop(context);
      if (local && toolName === "stop_computer_control") interrupt(context);
      const pointer = ["left_click", "click", "left_click_drag", "drag", "scroll"].includes(
        toolName,
      );
      if (!local || !isPlainObject(args)) {
        return { yieldedToHuman: false, result: await runAction() };
      }
      // 先固定当次观察的几何。等待租约过程中可能收到新帧，不能拿新帧标注旧点击。
      const feedback =
        pointer || args.target != null
          ? overlay.prepareFeedback(toolName, args, context)
          : undefined;
      // 语义输入只投影已确认的显式目标，不能额外申请鼠标租约或把输入参数交给视觉回调。
      const guarded = pointer
        ? await nativeV2.guardPointerAction(toolName, args, feedback.point, runAction, { signal })
        : { yieldedToHuman: false, result: await runAction() };
      if (guarded.yieldedToHuman && !signal?.aborted) interrupt(context);
      // 审批拒绝、让权和未确认的动作不能显示成功涟漪，也不能因视觉层故障重发动作。
      const result = guarded.result;
      if (
        !guarded.yieldedToHuman &&
        guarded.dispatched !== false &&
        !signal?.aborted &&
        confirmedDispatch(result, !pointer)
      ) {
        try {
          // Helper 可以在动作回执里附带新观察，下一次操作已按新编号寻址，不能复用旧位置。
          if (
            isPlainObject(result.structuredContent?.state) &&
            result.structuredContent.action_sent === true
          )
            overlay.recordObservation(context, result);
          feedback?.emit();
          if (pointer) onVisualAction?.({ toolName, arguments: args, context });
        } catch {
          // 视觉反馈失败不改变已完成的 Broker 回执。
          return guarded;
        }
      }
      return guarded;
    },
    recordObservation(context, result) {
      if (isLocalDesktop(context)) overlay.recordObservation(context, result);
    },
    clearSession: (context) => overlay.clearSession(context),
    async dispose() {
      overlay.dispose();
      await nativeV2.dispose();
    },
  };
}
