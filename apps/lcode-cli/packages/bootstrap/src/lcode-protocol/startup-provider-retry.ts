import { basename } from "node:path";
import type { Logger } from "@lcode/contracts";
import { isLCodeFileLockTimeoutError } from "@lcode/shared";
import { startProcessProviderRegistryRuntime } from "../app/process-provider-registry-runtime.js";
import { acquireProtocolStartupResource } from "./startup-resource.js";

export function acquireProtocolProviderRegistryRuntime(
  env: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
  logger: Logger,
) {
  return acquireProtocolStartupResource({
    signal,
    logger,
    create: () =>
      retryProviderRegistryStartup(
        () => startProcessProviderRegistryRuntime(env),
        signal,
        () =>
          logger.warn("Provider configuration is busy during Agent startup", {
            event: "lcode_protocol.startup.provider_barrier_busy",
          }),
      ),
    disposeLate: (runtime) => runtime.dispose(),
  });
}

export async function retryProviderRegistryStartup<T>(
  start: () => Promise<T>,
  signal: AbortSignal | undefined,
  onContention: () => void,
): Promise<T> {
  signal?.throwIfAborted();
  try {
    return await start();
  } catch (error) {
    signal?.throwIfAborted();
    // 中文依据：活跃的恢复屏障会让新 Agent 启动失败并立刻被 Host 再拉起。
    // 只重试已经结束的锁获取，保留恢复 journal 的校验和原锁许可。
    if (!isLCodeFileLockTimeoutError(error) || !(error instanceof Error)) throw error;
    const path = (error as NodeJS.ErrnoException).path;
    if (!path || basename(path) !== "provider-mutation-barrier") throw error;
    onContention();
    signal?.throwIfAborted();
    return await start();
  }
}
