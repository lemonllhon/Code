import { resolveWorktreeBindingHealthKind } from "@lcode/shared";
import type { CommandAck } from "@lcode/shared/lcode-protocol-v4";
import type { LCodeUiError } from "@/shared/lib/lcodeUiError.js";

class CommandFailure extends Error {
  constructor(
    message: string,
    readonly reasonCode?: string,
  ) {
    super(message);
  }
}

export function createCommandFailure(
  ack: Pick<CommandAck, "reasonCode" | "message">,
  fallback: string,
): Error {
  // Host 已提供真正的失败原因；只保留 reasonCode 会把缺接口等可诊断错误全部显示为通用发送失败。
  const details = [ack.reasonCode?.trim(), ack.message?.trim()].filter((value): value is string =>
    Boolean(value),
  );
  return new CommandFailure([...new Set(details)].join(": ") || fallback, ack.reasonCode);
}

export function toSendSubmissionError(
  error: unknown,
  fallback: string,
  sessionId: string | null,
): LCodeUiError {
  const detail = error instanceof Error ? error.message : String(error);
  const code = error instanceof CommandFailure ? error.reasonCode : undefined;
  // 受管工作树需要在任务目录修复。只把 Host 诊断放在详情，避免源目录的兼容解析误开放切换或采用分支。
  if (code && resolveWorktreeBindingHealthKind(code)) {
    return { code, message: fallback, detail, ...(sessionId ? { taskId: sessionId } : {}) };
  }
  // 冷恢复在接收输入前失败，没有 control.lastError。仅凭本会话的明确回执开放
  // 检出恢复，避免普通发送错误的诊断文本碰巧含有分支描述就能触发 Git 操作。
  if (
    sessionId &&
    (code === "SOURCE_CHECKOUT_CHANGED" ||
      code === "SOURCE_CHECKOUT_MISSING" ||
      code === "SOURCE_CHECKOUT_UNAVAILABLE")
  ) {
    return { code, message: detail, taskId: sessionId };
  }
  const runtimeModelUnavailable = detail.includes("provider.notInRegistry");
  return {
    code: runtimeModelUnavailable ? "LCODE_RUNTIME_MODEL_UNAVAILABLE" : "SEND_FAILED",
    message: runtimeModelUnavailable ? detail : fallback,
    detail,
    ...(sessionId ? { taskId: sessionId } : {}),
  };
}
