import { selectActiveConversationBranch, type SessionId } from "@lcode/contracts";
import type { ToolExecutionContext } from "../tool/types.js";
import { loadScopedSessionContextSnapshot } from "./read-session-context-snapshot.js";
import { extractSessionReferences } from "./references.js";

/** 只从当前已接受的真实用户输入派生跨项目读取范围，不接受模型传入的授权标志。 */
export async function resolveReferencedSessionWorkspace(
  context: ToolExecutionContext,
  sourceSessionId: SessionId,
): Promise<{ workspaceIdentity?: string; workspaceRoot: string } | undefined> {
  if (!context.turnId || !context.sessionStore || sourceSessionId === context.sessionId) return;
  const current = await loadScopedSessionContextSnapshot({
    sessionId: context.sessionId,
    sessionStore: context.sessionStore,
    workspace: context,
  });
  if (!current || context.abortSignal.aborted) return;
  // 原因：Host 可读多个项目，而普通深读仍按目录隔离；仅明确引用允许跨项目。
  // 必须先投影 active branch，避免旧轮次、合成消息或 rewind 丢弃内容授权来源读取。
  const revert = current.session.revert;
  // compact 只影响模型上下文；当前轮已接受的原始引用不能因摘要而失去读取能力。
  const acceptedBranch = selectActiveConversationBranch(current.messages, {
    branchCutAfterMessageId: revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: revert?.createdMessageID,
    rewindKeptMessageIds: revert?.keptMessageIDs,
    rewindTargetMessageId: revert?.targetMessageID,
  });
  const referenced = acceptedBranch.some(
    (message) =>
      message.info.role === "user" &&
      message.info.anchor?.origin === "realUser" &&
      message.info.anchor.turnId === context.turnId &&
      message.parts.some(
        (part) =>
          part.type === "text" &&
          !part.synthetic &&
          extractSessionReferences(part.text).includes(sourceSessionId),
      ),
  );
  if (!referenced) return;
  const source = await context.sessionStore.getSession(sourceSessionId);
  if (!source || source.id !== sourceSessionId || context.abortSignal.aborted) return;
  // 冻结来源 scope 后复用原有双读校验；来源在读取期间换 scope 时仍 fail closed。
  return {
    workspaceIdentity: source.workspaceID?.trim() || undefined,
    workspaceRoot: source.path || source.directory,
  };
}
