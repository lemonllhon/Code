import { RoutingError } from "@lcode/provider";
import type { RoutingInvocation } from "@lcode/shared";

/**
 * 与 RoutingScheduler.reserveResolved 保持一致的同机时效窗口：
 * - 允许最多 5s 的同机抖动超前；
 * - 超过 5min 视为 attempt 过期。
 */
const MAX_LOCAL_ATTEMPT_FUTURE_SKEW_MS = 5_000;
const MAX_LOCAL_ATTEMPT_AGE_MS = 300_000;

/**
 * 在生成 createdAt 的同一主机时钟域内校验 attempt 时效。
 *
 * 根因：远端 CLI 用远端系统时钟写入 createdAt，若跨机原样透传给桌面 RoutingScheduler
 * 与桌面 Date.now() 比较，两机时钟偏差超前 > 5s 或落后 >= 5min 时会误报 409 attempt-expired。
 * 因此必须在远端用远端自身时钟完成该校验，再在跨机边界剥离远端墙钟时间戳。
 */
export function assertLocalRoutingInvocationFresh(
  invocation: RoutingInvocation | undefined,
  now: number,
): void {
  const createdAt = invocation?.createdAt;
  if (createdAt === undefined) return;
  if (
    createdAt > now + MAX_LOCAL_ATTEMPT_FUTURE_SKEW_MS ||
    createdAt + MAX_LOCAL_ATTEMPT_AGE_MS <= now
  )
    throw new RoutingError("attempt-expired");
}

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
