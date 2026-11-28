import { rememberArtifactRow } from "./engine-artifacts.js";
import type { EngineState } from "./engine-state.js";
import { refToString, type ActorId, type NodeRecord } from "./types.js";

/** 只扫描一次启动快照。按 actor 注册反复读取节点，会重复读取所有历史结果。 */
export function recoverWorkflowNodes(
  state: EngineState,
  nodes: readonly NodeRecord[],
  recordedAskCounts: Map<ActorId, number>,
): void {
  for (const node of nodes) {
    if (node.kind === "report") state.countReport();
    else if (node.kind === "artifact" && node.status === "completed")
      rememberArtifactRow(state, node.artifactId, node.result);
    else if (
      node.kind === "ask" &&
      node.actorSiteId !== undefined &&
      node.actorOrdinal !== undefined
    ) {
      const actorId = refToString({ siteId: node.actorSiteId, ordinal: node.actorOrdinal });
      recordedAskCounts.set(actorId, (recordedAskCounts.get(actorId) ?? 0) + 1);
    }
  }
}
