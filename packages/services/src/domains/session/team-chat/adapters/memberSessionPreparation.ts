import type { LCodeSessionStateSnapshot } from "@lcode/shared";
import type {
  ILCodeAgentService,
  LCodeAgentSessionTarget,
} from "#src/domains/session/agent-host/lcodeAgent.js";
import type { MemberTurnRunRequest, MemberTurnRunResult } from "../app/ports.js";
import {
  memberResumeBlocker,
  memberTurnBaseline,
  memberTurnBusy,
} from "./sessionSnapshotHelpers.js";

type SessionPreparation =
  | { ok: false; result: MemberTurnRunResult }
  | {
      ok: true;
      bindingId?: string;
      baseline: ReturnType<typeof memberTurnBaseline>;
      snapshot: LCodeSessionStateSnapshot;
    };

/** 只有第一次新建后可直接读取。已有绑定可能已被 CLI 回收，须先恢复原会话。 */
export async function prepareMemberSnapshot(
  agent: ILCodeAgentService,
  request: MemberTurnRunRequest,
  target: LCodeAgentSessionTarget,
  purpose: "resume" | "worktree_source" | "created" | "observe",
  expectedBindingId?: string,
): Promise<SessionPreparation> {
  // 新成员只借用原成员的工作树，失败或取消时也不能把来源会话登记给新成员。
  const sourceOnly = purpose === "worktree_source";
  const ownSession = sourceOnly ? {} : { sessionId: target.sessionId };
  const failed = (errorMessage: string, errorCode = "session_unavailable"): SessionPreparation => ({
    ok: false,
    result: request.signal.aborted
      ? { ...ownSession, text: "", cancelled: true }
      : { ...ownSession, text: "", errorCode, errorMessage },
  });
  let snapshot: LCodeSessionStateSnapshot;
  try {
    snapshot =
      purpose === "created" ? await agent.readSession(target) : await agent.resumeSession(target);
  } catch {
    // 宿主记录恢复诊断，群消息不暴露底层路径、供应商配置或远端错误原文。
    return failed(
      sourceOnly || purpose === "created"
        ? "无法确认原工作树，消息未发送。请检查项目连接和工作树后重试。"
        : "未能恢复成员的原会话，消息未发送。请检查工作区连接和会话状态后重试。",
    );
  }
  if (request.signal.aborted) {
    return { ok: false, result: { ...ownSession, text: "", cancelled: true } };
  }
  const blocker = memberResumeBlocker(snapshot, target, request.room.project);
  if (blocker) return failed(blocker);
  // 新邀请在派发前就明确被挡下。与旧任务断线后需要取回结果的断点区分。
  if (!sourceOnly && purpose !== "observe" && memberTurnBusy(snapshot)) {
    return failed(
      "原会话仍在执行或等待审批，消息未发送。请先处理上一轮任务再重试。",
      "session_busy_before_send",
    );
  }
  const bindingId = snapshot.session.workspace.executionBindingId;
  if (
    (expectedBindingId && bindingId !== expectedBindingId) ||
    (bindingId && request.onProjectWorktreeBound?.({ executionBindingId: bindingId }) === false)
  ) {
    return failed("群会话分段或工作树绑定已变更，消息未发送。请确认当前群项目后重试。");
  }
  return {
    ok: true,
    snapshot,
    bindingId,
    baseline: memberTurnBaseline(sourceOnly ? undefined : snapshot),
  };
}
