import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import { ProductProjection } from "./product-projection.js";
import { HYDRATION_TRACE_ID } from "./projection-state.js";
import { cacheMetricDisplay } from "@lcode/shared/lcode-protocol-v4";

test("coverage follows the original accepted cumulative scope and auxiliary/hydration gates", () => {
  const projection = new ProductProjection("fixture", "epoch");
  let sequenceNumber = 0;
  const event = (usage: unknown, querySource = "main_turn", traceId = "trace"): SessionEvent =>
    ({
      id: `e-${++sequenceNumber}`,
      sequenceNumber,
      sessionId: "fixture",
      traceId,
      timestamp: new Date(1),
      type: SessionEventType.ModelComplete,
      payload: { content: "", stopReason: "stop", querySource, usage },
    }) as SessionEvent;
  const first = event({ inputTokens: 10, cacheWriteTokens: 0, cacheWriteTokensReported: true });
  projection.applyEvent(first);
  assert.equal(projection.getSnapshot().usage.cacheCoverage?.write.reportedRequests, 1);
  projection.applyEvent(event({ cacheWriteTokensReported: false }));
  projection.applyEvent(event({ inputTokens: 5, cacheWriteTokens: 0 }));
  projection.applyEvent(event({ cacheWriteTokens: 99 }, "compact"));
  projection.applyEvent(event({ cacheWriteTokens: 0 }, "main_turn", HYDRATION_TRACE_ID));
  const usage = projection.getSnapshot().usage;
  assert.equal(usage.cumulative.cacheWriteTokens, 0);
  assert.deepEqual(usage.cacheCoverage?.write, {
    reportedRequests: 1,
    unreportedRequests: 1,
    legacyUnknownRequests: 1,
    legacyBaselineUnknown: false,
  });
});

test("a legacy zero seed cannot become a known zero after the first new reported request", () => {
  const projection = new ProductProjection("fixture", "epoch");
  projection.seedUsage({
    contextWindow: { usedTokens: 0, maxTokens: null, autoCompactThresholdTokens: null },
    cumulative: { inputTokens: 0, cacheWriteTokens: 0 },
  });
  projection.applyEvent({
    id: "reported",
    sequenceNumber: 1,
    sessionId: "fixture",
    traceId: "trace",
    timestamp: new Date(1),
    type: SessionEventType.ModelComplete,
    payload: {
      querySource: "main_turn",
      stopReason: "stop",
      content: "",
      usage: { inputTokens: 10, cacheWriteTokens: 0, cacheWriteTokensReported: true },
    },
  } as SessionEvent);
  const coverage = projection.getSnapshot().usage.cacheCoverage;
  assert.equal(coverage?.write.legacyBaselineUnknown, true);
  assert.deepEqual(cacheMetricDisplay(0, coverage?.write), { value: null, partial: false });
});
