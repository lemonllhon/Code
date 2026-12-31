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
  return {
    handleVisualOnlyTool: (toolName, args, context) =>
      overlay.handleVisualOnlyTool(toolName, args, context, onVisualAction),
    async beforeAndRun(toolName, args, context, runAction, signal) {
      if (
        !isLocalDesktop(context) ||
        !isPlainObject(args) ||
        !["left_click", "click", "left_click_drag", "drag", "scroll"].includes(toolName)
      ) {
        return { yieldedToHuman: false, result: await runAction() };
      }
      // 先固定当次观察的几何。等待租约过程中可能收到新帧，不能拿新帧标注旧点击。
      const feedback = overlay.prepareFeedback(toolName, args, context);
      const guarded = await nativeV2.guardPointerAction(toolName, args, feedback.point, runAction, {
        signal,
      });
      // 审批拒绝、让权和未确认的动作不能显示成功涟漪，也不能因视觉层故障重发动作。
      const result = guarded.result;
      if (
        !guarded.yieldedToHuman &&
        !signal?.aborted &&
        Array.isArray(result?.content) &&
        !result.isError &&
        result.structuredContent?.action_sent !== false &&
        !["not_sent", "possibly_sent"].includes(result.structuredContent?.dispatch_status)
      ) {
        try {
          feedback.emit();
          onVisualAction?.({ toolName, arguments: args, context });
        } catch (_feedbackError) {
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
