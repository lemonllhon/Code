import type { Logger, SessionId, TraceContext } from "@lcode/contracts";
import type { ClientFacingPorts } from "./child-client-ports.js";
import type { AgentRuntime } from "../agent-runtime.js";

/** 关闭每个已获取的子资源，保留子轮的原始故障及其 cause。 */
export async function settleChildRuntime(
  runtime: AgentRuntime,
  traceContext: TraceContext,
  cancelled: boolean,
  executionFailed: boolean,
  logger?: Logger,
) {
  const reason = cancelled ? "subagent_cancelled" : "subagent_terminal";
  let failed = executionFailed;
  const cleanup = async (phase: string, work: () => void | Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      logger?.warn("Child runtime cleanup failed", {
        event: "subagent.cleanup.failed",
        phase,
        traceId: traceContext.traceId,
        childSessionId: traceContext.sessionId,
        parentToolCallId: traceContext.attributes?.parentToolCallId,
      });
      if (!failed) {
        failed = true;
        throw error;
      }
    }
  };
  try {
    await cleanup("background", async () => {
      runtime.sealBackgroundTaskNotifications({ reason, traceContext });
      if (reason === "subagent_cancelled") {
        await runtime.cancelRunningRuntimeBackgroundTasks({ reason, traceContext });
      }
    });
  } finally {
    await cleanup("close", () => runtime.closeBrowserSession());
  }
}

/** 构造前的 scope 由本事务持有，成功移交 runtime；失败清理由父 residency 和 broker 共同收尾。 */
export function constructChildRuntimeWithPorts<T>(input: {
  sessionId: SessionId;
  createPorts(): ClientFacingPorts;
  construct(ports: ClientFacingPorts): T;
  trackCleanup(work: Promise<void>): Promise<void>;
  logger?: Logger;
  traceContext?: TraceContext;
}): T {
  const ports = input.createPorts();
  try {
    return input.construct(ports);
  } catch (cause) {
    // 端口先于构造器分配，构造抛错曾漏关 child scope；不能等返回 runtime 后才装 finally。
    const cleanup = Promise.resolve().then(async () => {
      await ports.browserControlPort?.closeSession?.({
        sessionId: input.sessionId,
        traceContext: input.traceContext,
      });
    });
    void input.trackCleanup(cleanup).catch((error: unknown) => {
      input.logger?.warn?.("Child runtime construction cleanup failed", {
        event: "runtime.child.construction_cleanup_failed",
        sessionId: input.sessionId,
        traceId: input.traceContext?.traceId,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    });
    throw cause;
  }
}
