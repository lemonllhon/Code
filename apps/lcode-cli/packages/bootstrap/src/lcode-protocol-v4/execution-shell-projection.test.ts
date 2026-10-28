import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import { applyConversationDeltas } from "@lcode/shared/lcode-protocol-v4";
import { ProductProjection } from "./product-projection.js";

test("actual Shell follows accepted turn events in continuous deltas and cold replay, old events remain unknown", () => {
  const live = new ProductProjection("session-shell", "epoch");
  const cold = new ProductProjection("session-shell", "epoch");
  let delivered = structuredClone(live.getSnapshot());
  for (const [i, executionShell] of [
    undefined,
    { name: "Git Bash", path: "C:/Git/bin/bash.exe", dialect: "git-bash", source: "auto-detected" },
    {
      name: "PowerShell 7",
      path: "C:/Shell Apps/pwsh.exe",
      dialect: "powershell",
      source: "user-config",
    },
  ].entries()) {
    const event = {
      id: `event-${i}`,
      sessionId: "session-shell",
      turnId: `turn-${i}`,
      traceId: "trace",
      sequenceNumber: i + 1,
      timestamp: new Date(i * 100),
      type: SessionEventType.TurnStarted,
      payload: { turnNumber: i, input: "fixture", executionShell },
    } as SessionEvent;
    delivered = applyConversationDeltas(delivered, live.applyEvent(event));
    cold.applyEvent(event);
    assert.deepEqual(delivered.config.executionShell, executionShell);
    assert.deepEqual(cold.getSnapshot().config.executionShell, executionShell);
  }
});
