import { calibrateLocalTtftClock, localTtftNow } from "@lcode/shared";
import type { ILCodeAgentService } from "@lcode/services";
import { getLocalTtftObserver } from "@/features/conversation/telemetry/localTtftObserver.js";

const TTFT_CALIBRATION_RETRY_COOLDOWN_MS = 10_000;

/**
 * 本地 TTFT 时钟校准单飞器：成功样本写入 LocalTtftObserver（由其 60s TTL 管控），
 * 失败或未返回有效 clock 时进入 10s 本地冷却，避免连续对话帧逐帧重发 queryConversationCommandsV4。
 */
export function createLocalTtftClockCalibrator(
  agentService: Pick<ILCodeAgentService, "queryConversationCommandsV4">,
  workspace: { workspacePath: string; workspaceIdentity?: string },
): () => void {
  let flight: Promise<void> | undefined;
  let cooldownUntil = 0;
  return () => {
    const observer = getLocalTtftObserver();
    const now = localTtftNow();
    if (
      workspace.workspaceIdentity?.trim() ||
      !observer?.needsCalibration(workspace.workspacePath) ||
      flight ||
      now < cooldownUntil
    )
      return;
    const start = now;
    flight = agentService
      .queryConversationCommandsV4({
        ...workspace,
        commands: [{ sessionId: null, commandId: `ttft-clock-${crypto.randomUUID()}` }],
        clock: true,
      })
      .then((result) => {
        const end = localTtftNow();
        const clock = result.clock && calibrateLocalTtftClock(start, end, result.clock);
        if (clock) {
          cooldownUntil = 0;
          observer.calibrate(workspace.workspacePath, clock);
        } else {
          cooldownUntil = end + TTFT_CALIBRATION_RETRY_COOLDOWN_MS;
        }
      })
      .catch(() => {
        cooldownUntil = localTtftNow() + TTFT_CALIBRATION_RETRY_COOLDOWN_MS;
      })
      .finally(() => {
        flight = undefined;
      });
  };
}
