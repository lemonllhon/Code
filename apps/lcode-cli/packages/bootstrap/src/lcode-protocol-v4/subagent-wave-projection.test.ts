import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent, type SessionId } from "@lcode/contracts";
import type { SubagentRow } from "@lcode/shared/lcode-protocol-v4";
import { ProductProjection } from "./product-projection.js";

function makeSpawnEvent(overrides: {
  sequenceNumber: number;
  agentId: string;
  parentToolCallId: string;
  childSessionId: string;
  waveId?: string;
  resumed?: boolean;
}): SessionEvent {
  return {
    eventId: `evt_${overrides.sequenceNumber}`,
    sessionId: "sess_parent" as SessionId,
    sequenceNumber: overrides.sequenceNumber,
    timestamp: new Date(1_700_000_000_000 + overrides.sequenceNumber * 1000),
    type: SessionEventType.SubagentSpawned,
    payload: {
      agentId: overrides.agentId,
      agentType: "Explore",
      childSessionId: overrides.childSessionId,
      description: `Task ${overrides.agentId}`,
      parentToolCallId: overrides.parentToolCallId,
      ...(overrides.waveId ? { waveId: overrides.waveId } : {}),
      ...(overrides.resumed ? { resumed: true, background: true } : {}),
      status: "running",
    },
  } as unknown as SessionEvent;
}

test("ProductProjection preserves waveId on SubagentRow across live stream and cold replay", () => {
  const events: SessionEvent[] = [
    makeSpawnEvent({
      sequenceNumber: 1,
      agentId: "agent_1",
      parentToolCallId: "tc_1",
      childSessionId: "sess_child_1",
      waveId: "wave:turn_1:tc_1",
    }),
    makeSpawnEvent({
      sequenceNumber: 2,
      agentId: "agent_2",
      parentToolCallId: "tc_2",
      childSessionId: "sess_child_2",
      waveId: "wave:turn_1:tc_1",
    }),
    // Resume 事件不含 waveId 时不得擦除原有波次标识
    makeSpawnEvent({
      sequenceNumber: 3,
      agentId: "agent_1",
      parentToolCallId: "tc_send_1",
      childSessionId: "sess_child_1",
      resumed: true,
    }),
    // 历史事件无 waveId 时保持向后兼容
    makeSpawnEvent({
      sequenceNumber: 4,
      agentId: "agent_legacy",
      parentToolCallId: "tc_legacy",
      childSessionId: "sess_child_legacy",
    }),
  ];

  // desktop-continuous: 逐条实时喂入
  const live = new ProductProjection("sess_parent", "epoch_1");
  for (const event of events) live.applyEvent(event);

  // web-remote-replayable: 冷恢复完整回放同一事件流
  const replayed = new ProductProjection("sess_parent", "epoch_1");
  replayed.beginHydrationReplay();
  for (const event of events) replayed.applyHydrationEvent(event);
  replayed.completeHydrationReplay();

  for (const [label, projection] of [
    ["live", live],
    ["replayed", replayed],
  ] as const) {
    const subagents = projection
      .getSnapshot()
      .rows.window.filter((row): row is SubagentRow => row.kind === "subagent");
    assert.equal(subagents.length, 3, `${label}: expected 3 subagent rows`);
    assert.equal(
      subagents[0]!.waveId,
      "wave:turn_1:tc_1",
      `${label}: agent_1 keeps waveId after resume`,
    );
    assert.equal(subagents[1]!.waveId, "wave:turn_1:tc_1", `${label}: agent_2 shares waveId`);
    assert.equal(subagents[2]!.waveId, undefined, `${label}: legacy spawn omits waveId cleanly`);
  }
});
