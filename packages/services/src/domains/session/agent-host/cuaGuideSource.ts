import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import type { CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import type { LCodeAgentV4ConnectionContext } from "./lcodeAgentConnectionContext.js";

// 不能用调用方填入的 clientMode 区分远控与本地引导。原 Host 的连接上下文是唯一可信来源。
export function withLocalCuaGuideSource(
  envelope: CommandEnvelope,
  workspace: { remoteSessionId?: string; workspaceIdentity?: string },
  connection?: Pick<LCodeAgentV4ConnectionContext, "clientMode" | "source"> | null,
): CommandEnvelope {
  const { localCuaGuide: _untrusted, ...wire } = envelope;
  if (
    connection?.clientMode !== "desktop-continuous" ||
    // 小窗自动断句和补充指令也走 guide，标记人工纠偏会封闭本轮后续所有电脑操作。
    connection.source === "desktop-assistant" ||
    wire.type !== "sendText" ||
    !wire.sessionId ||
    workspace.remoteSessionId ||
    isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
  )
    return wire;
  return { ...wire, localCuaGuide: true };
}
