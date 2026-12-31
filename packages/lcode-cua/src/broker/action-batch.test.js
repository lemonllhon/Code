import assert from "node:assert/strict";
import test from "node:test";
import { executeActionBatch } from "./action-batch.js";
import { computeZoomCropRegion, mapCropCoordToScreen } from "./crop-zoom.js";

const baseContext = {
  sessionId: "sess-batch-1",
  runtimeScope: "main",
  workspaceKey: "/workspace/app",
  clientMode: "desktop-continuous",
  deliveryKind: "desktop-continuous",
};

test("executeActionBatch runs multi-step pipeline, waits for settle, emits visual cues, and aborts cleanly on failure", async () => {
  const executed = [];
  const visuals = [];
  let statePolls = 0;

  const fakeRuntime = {
    async execute({ toolName, arguments: args }) {
      executed.push({ toolName, args });
      if (toolName === "get_app_state") {
        statePolls += 1;
        return {
          content: [{ type: "text", text: "{}" }],
          structuredContent: {
            elements:
              statePolls >= 2
                ? [{ visible: true, name: "Saved" }]
                : [{ visible: true, name: "Saving" }],
          },
        };
      }
      if (args?.failHere) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                code: "ELEMENT_UNAVAILABLE",
                message: "Button disappeared",
                action_sent: true,
                dispatch_status: "possibly_sent",
              }),
            },
          ],
        };
      }
      return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
    },
    async closeSession() {},
    async dispose() {},
  };

  const okBatch = await executeActionBatch({
    runtime: fakeRuntime,
    context: baseContext,
    onVisualAction: (ev) => visuals.push(ev.toolName),
    steps: [
      {
        method: "highlight_screen",
        args: { id: "h1", x: 100, y: 100, width: 80, height: 30, style: "teach" },
      },
      { method: "left_click", args: { coordinate: [140, 115] } },
      {
        method: "wait_settled",
        args: { app_ref: { pid: 10, window_id: 1 }, waitFor: "Saved", timeoutMs: 800, pollMs: 60 },
      },
      { method: "type", args: { text: "hello" } },
    ],
  });
  assert.equal(okBatch.ok, true);
  assert.equal(okBatch.completedSteps, 4);
  assert.deepEqual(visuals, ["highlight_screen", "left_click", "wait_settled", "type"]);

  // Failure mid-batch MUST halt remaining steps and preserve possibly_sent.
  executed.length = 0;
  const failBatch = await executeActionBatch({
    runtime: fakeRuntime,
    context: baseContext,
    steps: [
      { method: "left_click", args: { coordinate: [20, 20] } },
      { method: "left_click", args: { coordinate: [40, 40], failHere: true } },
      { method: "type", args: { text: "must-not-run" } },
    ],
  });
  assert.equal(failBatch.ok, false);
  assert.equal(failBatch.completedSteps, 1);
  assert.equal(failBatch.failedStepIndex, 1);
  assert.equal(failBatch.actionSent, true);
  assert.equal(failBatch.dispatchStatus, "possibly_sent");
  assert.equal(executed.length, 2);
});

test("computeZoomCropRegion and mapCropCoordToScreen round-trip narrow target coordinates cleanly", () => {
  const crop = computeZoomCropRegion({
    screenWidth: 2560,
    screenHeight: 1440,
    focusX: 1280,
    focusY: 720,
    zoomFactor: 4,
  });
  assert.equal(crop.width, 640);
  assert.equal(crop.height, 360);
  assert.equal(crop.originX, 960);
  assert.equal(crop.originY, 540);

  const center = mapCropCoordToScreen(crop, crop.outputWidth / 2, crop.outputHeight / 2);
  assert.deepEqual(center, { x: 1280, y: 720 });

  const edge = computeZoomCropRegion({
    screenWidth: 1920,
    screenHeight: 1080,
    focusX: 10,
    focusY: 10,
    zoomFactor: 3,
  });
  assert.equal(edge.originX, 0);
  assert.equal(edge.originY, 0);
});
