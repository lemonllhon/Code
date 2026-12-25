import {
  isPortableModelRequest,
  type AuthModel,
  type AuthWireProtocol,
} from "@lcode/provider-node";
import type { RoutingRequest, RoutingScheduler, RoutingCandidate } from "@lcode/provider";
import type { RoutingInvocation } from "@lcode/shared";

// 只有已审查逐次按目标账号重建请求的驱动才能参与。协议相同不能证明插件没有远端会话。
function statelessDriver(channel: string, model: AuthModel) {
  if (model.id === "auto") return false;
  switch (channel) {
    case "codex":
    case "chatgpt-api":
    case "grok":
      return model.protocol === "openai-responses";
    case "copilot":
    case "commandcode-plan":
    case "factory":
    case "zed":
      return true;
    case "devin":
      return (
        model.protocol === "openai-chat-completions" || model.protocol === "anthropic-messages"
      );
    case "gemini":
    case "bigmodel":
    case "zai":
    case "minimax-code":
    case "minimax-code-global":
      return model.protocol === "anthropic-messages";
    case "dumate":
    case "mimo-app":
    case "cline":
      return model.protocol === "openai-chat-completions";
    default:
      return false;
  }
}

export function planAccountRequest(
  owner: RoutingScheduler,
  candidates: RoutingCandidate[],
  context: RoutingInvocation,
  channel: string,
  model: AuthModel | undefined,
  demands: Record<string, number>,
  signal: AbortSignal,
  hasHostTicket: boolean,
  body?: ArrayBuffer,
) {
  const input: RoutingRequest = {
    accountQuotaPolicy: "keep",
    attemptId: context.attemptId,
    // 已验证票据由签发 Host 用单调时间复核，CLI 墙钟不参与本次准入。
    createdAt: hasHostTicket ? undefined : context.createdAt,
    scopeKey: JSON.stringify([
      context.workspaceKey,
      context.remoteSessionId ?? null,
      context.sessionId,
      context.executionId ?? null,
      context.actorId ?? null,
      channel,
      model?.protocol,
      model?.id,
      context.compatibilityKey ?? null,
    ]),
    turnId: context.turnId,
    modelKey: JSON.stringify([model?.protocol, model?.id, "completion"]),
    workUnits: context.tokens?.total ?? 4096,
    tokens: context.tokens,
    demands,
    signal,
  };
  let portable: boolean | undefined;
  // 正常请求不解析正文；原绑定被拒且存在备选时才检查。判定只在这次物理请求内复用。
  // 反馈索引的生命周期比请求长，检查时传入字节，不能让闭包长期持有整份上下文。
  const canTransfer = (bytes?: ArrayBuffer) =>
    (portable ??= Boolean(
      model &&
      bytes &&
      candidates.length > 1 &&
      context.turnId &&
      statelessDriver(channel, model) &&
      candidates.every((c) => c.portability === "unknown") &&
      isPortableModelRequest(model.protocol, bytes),
    ));
  let plan = owner.plan(candidates, input);
  if ((plan.reason === "quota-exhausted" || plan.reason === "route-cooling") && canTransfer(body)) {
    input.accountQuotaPolicy = "rebind-if-exhausted";
    plan = owner.plan(candidates, input);
  }
  return { input, plan, canTransfer };
}

interface RoutableAccount {
  channelId: string;
  enabled: boolean;
  models: readonly AuthModel[];
}

/** One routing rule shared by ticket issuance and execution, including manual model IDs. */
export function resolveProviderAccountRoutes<T extends RoutableAccount>(
  accounts: readonly T[],
  channelId: string,
  modelId: string,
  protocol?: AuthWireProtocol,
): { account: T; model: AuthModel }[] {
  const channel = accounts.filter((account) => account.channelId === channelId);
  const known = channel.some((account) => account.models.some((model) => model.id === modelId));
  const candidates = channel
    .filter((account) => account.enabled)
    .flatMap((account) => {
      const model = account.models.find(
        (item) => (!known || item.id === modelId) && (!protocol || item.protocol === protocol),
      );
      // 手动模型只复用已授权端点；目录已知的模型不借手动回退绕过账号模型范围。
      return model
        ? [{ account, model: known ? model : { ...model, id: modelId, name: modelId } }]
        : [];
    });
  const selected = protocol ?? candidates[0]?.model.protocol;
  return candidates.filter(({ model }) => model.protocol === selected);
}
