import type {
  CommandType,
  CommandAck,
  CommandKey,
  CommandsQueryParams,
  CommandsQueryResult,
} from "@lcode/shared/lcode-protocol-v4";
import type { ComposerSubmissionConfig } from "@/features/composer/core/composerSubmissionConfig.js";

export function submissionConfigFromCommand(
  type: CommandType,
  payload: Record<string, unknown>,
): ComposerSubmissionConfig | null {
  const candidate =
    type === "createSession"
      ? (payload.firstInput as Record<string, unknown> | undefined)
      : type === "sendText" || type === "sendGoalCommand" || type === "sendStrictGoalCommand"
        ? payload
        : undefined;
  if (!candidate?.modelSelection || !candidate.mode) return null;
  return {
    modelSelection: candidate.modelSelection as ComposerSubmissionConfig["modelSelection"],
    mode: candidate.mode as ComposerSubmissionConfig["mode"],
    planEnabled:
      typeof candidate.planEnabled === "boolean"
        ? candidate.planEnabled
        : candidate.mode === "plan",
  };
}

// 普通输入可以携带项目提示和编排信息，严格目标协议只允许冻结的三个配置字段。
export function goalCommandFields({
  mode,
  planEnabled,
  modelSelection,
}: Pick<ComposerSubmissionConfig, "mode" | "planEnabled" | "modelSelection">) {
  return { mode, planEnabled, modelSelection };
}

// 工作树创建的同键重试可能返回原结果，仅复用已确认的创建回执。
export function goalCreatedSession(ack: Pick<CommandAck, "status" | "result" | "reasonCode">) {
  if (ack.status !== "accepted" && ack.status !== "duplicate")
    throw new Error(ack.reasonCode ?? "createSession 被拒绝");
  if (ack.result?.type !== "createSession" || !ack.result.sessionId.trim())
    throw new Error("createSession 缺少 sessionId");
  return ack.result.sessionId;
}

interface StrictGoalRequest {
  scope: string;
  sessionId: string | null;
  prewarm?: { sessionId: string; beginPromotion(): boolean; promote(): void } | null;
  createPayload: Record<string, unknown>;
  payload: Record<string, unknown>;
  dispatch: (
    type: "sendStrictGoalCommand" | "createSession",
    payload: Record<string, unknown>,
    id: string | null,
    remember: (key: CommandKey) => void,
  ) => Promise<CommandAck>;
  isNotSent: (error: unknown) => boolean;
  promote: (id: string, commandId: string) => void;
}

// 只记本次弹框绑定的空会话和未确认的命令键。断连后用户点击的操作只能查询，不重发。
export class StrictGoalDraft {
  private target?: { scope: string; id: string; promote?: () => void };
  private pending?: CommandKey;
  private onCreated?: StrictGoalRequest["promote"];
  private scope?: string;
  get waiting() {
    return !!this.pending;
  }
  private finish(id: string, commandId: string) {
    this.target?.promote?.();
    this.onCreated?.(id, commandId);
  }
  async reconcile(
    query: (params: CommandsQueryParams) => Promise<CommandsQueryResult>,
    settle: (id: string | null, commandId: string) => void,
  ) {
    const key = this.pending;
    if (!key) return "blocked" as const;
    const { results } = await query({ commands: [key] });
    const ack = results.find(
      (item) => item.key.sessionId === key.sessionId && item.key.commandId === key.commandId,
    )?.result;
    if (
      this.pending !== key ||
      !ack ||
      ack === "unknown" ||
      ack.commandId !== key.commandId ||
      ack.reasonCode === "fault.command.queryUnavailable"
    )
      return "blocked" as const;
    if (key.sessionId === null && (ack.status === "accepted" || ack.status === "duplicate")) {
      this.target = { scope: this.scope!, id: goalCreatedSession(ack) };
    }
    this.pending = undefined;
    settle(key.sessionId, key.commandId);
    if (key.sessionId === null || (ack.status !== "accepted" && ack.status !== "duplicate"))
      return "blocked" as const;
    this.finish(key.sessionId, key.commandId);
    return "sent" as const;
  }

  async submit(input: StrictGoalRequest) {
    const { scope, sessionId, prewarm, promote } = input;
    if (this.pending || (this.target && this.target.scope !== scope))
      throw new Error("Review prior goal submission");
    this.scope = scope;
    this.onCreated = sessionId ? undefined : promote;
    const dispatch = async (
      type: "createSession" | "sendStrictGoalCommand",
      payload: Record<string, unknown>,
      id: string | null,
    ) => {
      try {
        const ack = await input.dispatch(type, payload, id, (key) => {
          this.pending = { sessionId: key.sessionId, commandId: key.commandId };
        });
        this.pending = undefined;
        return ack;
      } catch (error) {
        if (input.isNotSent(error)) this.pending = undefined;
        throw error;
      }
    };
    if (!sessionId && !this.target) {
      if (prewarm?.beginPromotion())
        this.target = { scope, id: prewarm.sessionId, promote: () => prewarm.promote() };
      else
        this.target = {
          scope,
          id: goalCreatedSession(await dispatch("createSession", input.createPayload, null)),
        };
    }
    const id = sessionId ?? this.target?.id;
    if (!id) throw new Error("Missing strict goal session");
    const ack = await dispatch("sendStrictGoalCommand", input.payload, id);
    if (ack.status !== "accepted") throw new Error(ack.reasonCode ?? ack.status);
    this.finish(id, ack.commandId);
  }
}
