import { traceContextToLogContext } from "../deps.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import { collectContextSourceStatistics } from "../../context/source-statistics.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import type { ModelToolContract } from "@lcode/contracts";

/** Derived diagnostics at the original request boundary; no change to request admission or content. */
export function observeModelRequestStarted(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  messageCount: number,
  requestEntries: readonly RuntimeMessageEntry[],
  tools: readonly ModelToolContract[] = [],
): void {
  state.contextObservationCount = (state.contextObservationCount ?? 0) + 1;
  runtime.logger?.info("Model request started", {
    ...traceContextToLogContext(state.turnTraceContext),
    event: "model.request.started",
    module: "core.runtime",
    status: "started",
    messageCount,
    requestOrdinal: state.contextObservationCount,
    // provider 可将多种来源合并到一条 system 消息；统计必须读取合并前的同一请求快照。
    contextSources: collectContextSourceStatistics(
      runtime.latestContextBuildResult?.sections ?? [],
      requestEntries,
      tools,
    ),
    iteration: state.toolCallCount === 0 ? 0 : Math.ceil(state.toolCallCount / 10),
  });
}
