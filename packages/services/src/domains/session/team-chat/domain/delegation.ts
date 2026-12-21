import type { TeamCall, TeamMember } from "@lcode/shared";
import { canReceiveDelegation, detectWaitCycle, resolveMemberByHandle } from "./protocol.js";

function normalizeGoal(goal: string) {
  return goal.trim().replace(/\s+/gu, " ");
}

/** 按当前成员身份校验，避免同一成员的名字、角色名和 ID 分别触发执行。 */
export function checkDelegation(
  caller: TeamMember,
  item: { to: string; goal: string },
  members: readonly TeamMember[],
  active: readonly TeamCall[],
  completed: readonly TeamCall[],
) {
  const target = resolveMemberByHandle(members, item.to);
  if (!target || item.goal === "<specific assignment>") {
    return { error: `委派未生效，无法确认「${item.to}」的成员身份或工作目标。` };
  }
  if (detectWaitCycle(active, caller.memberId, target.memberId)) {
    return {
      error: `等待图判环拦截：禁止 ${caller.displayName} → ${target.displayName} 形成循环委派。`,
      cycle: true,
    };
  }
  if (
    completed.some(
      (c) =>
        c.targetMemberId === target.memberId && normalizeGoal(c.goal) === normalizeGoal(item.goal),
    )
  ) {
    return { error: `已保留「${target.displayName}」的交付结果，跳过重复委派。` };
  }
  if (!canReceiveDelegation(target) || active.some((c) => c.targetMemberId === target.memberId)) {
    return { error: `「${target.displayName}」已分配或当前不可用，本项未派发。` };
  }
  return { target };
}
