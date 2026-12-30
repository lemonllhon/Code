import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import type { CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";

// 不能用调用方填入的 clientMode 区分远控与本地引导。原 Host 的连接上下文是唯一可信来源。
export function withLocalCuaGuideSource(
  envelope: CommandEnvelope,
  workspace: { remoteSessionId?: string; workspaceIdentity?: string },
  trustedMode?: "desktop-continuous" | "web-remote-replayable",
): CommandEnvelope {
  const { localCuaGuide: _untrusted, ...wire } = envelope;
  if (
    trustedMode !== "desktop-continuous" ||
    wire.type !== "sendText" ||
    !wire.sessionId ||
    workspace.remoteSessionId ||
    isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
  )
    return wire;
  return { ...wire, localCuaGuide: true };
}
