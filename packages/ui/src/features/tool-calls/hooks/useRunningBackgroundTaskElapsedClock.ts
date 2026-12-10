import { useForegroundNow } from "@/shared/hooks/useForegroundNow.js";

export function useRunningBackgroundTaskElapsedClock(runningTaskCount: number) {
  // 单个任务完成不应重启整组计时器；同时复用前景时钟在窗口最小化/失焦时暂停秒表，激活瞬间对齐。
  return useForegroundNow(runningTaskCount > 0, 1000);
}
