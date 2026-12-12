import type { RoutingInvocation } from "@lcode/shared";

/**
 * 剥离跨主机不可比的绝对墙钟字段 createdAt，保留其余全部路由与幂等字段。
 *
 * 不能在桌面侧用桌面 Date.now() 覆写 createdAt：RoutingScheduler 会把 createdAt
 * 编入 attempt 幂等 fingerprint，每次重试覆写会导致同 attemptId 误报 attempt-conflict。
 */
export function stripCrossHostRoutingClock(
  invocation: RoutingInvocation | undefined,
): RoutingInvocation | undefined {
  if (!invocation || invocation.createdAt === undefined) return invocation;
  const { createdAt: _remoteClock, ...rest } = invocation;
  return rest;
}
