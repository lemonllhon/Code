import { setTimeout as sleep } from "node:timers/promises";

/**
 * V2 阶段 3：在 `agent.computerUse.computer` 逃逸口挂载单 cell 批执行与局部放大裁切辅助方法，
 * 避免每一步都冷启动新的 `node_repl` Worker，同时不向 `Target` 增加任何成员。
 */
export function attachFastBatchHelpers(
  computer,
  methodNames,
  excluded,
  call,
  unwrapEnvelope,
  brokerErrorCodeOf,
  ErrorType,
) {

  Object.defineProperty(computer, "runBatch", {
    enumerable: true,
    value: async (steps, options = {}) => {
      if (!Array.isArray(steps) || steps.length === 0 || steps.length > 16) {
        throw new ErrorType("runBatch requires 1..16 steps.", { code: "INVALID_REQUEST" });
      }
      const delayMs =
        typeof options.stepDelayMs === "number" && Number.isFinite(options.stepDelayMs)
          ? Math.max(0, Math.min(2_000, Math.round(options.stepDelayMs)))
          : 0;
      const results = [];
      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i];
        const method = typeof step?.method === "string" ? step.method : "";
        if (!methodNames.includes(method) || excluded.has(method)) {
          return {
            ok: false,
            completedSteps: i,
            totalSteps: steps.length,
            failedStepIndex: i,
            errorCode: "INVALID_STEP",
            results,
          };
        }
        const raw = await call(method, step.args ?? {});
        if (raw?.isError === true) {
          return {
            ok: false,
            completedSteps: i,
            totalSteps: steps.length,
            failedStepIndex: i,
            errorCode: brokerErrorCodeOf(raw) ?? "INTERNAL",
            results,
          };
        }
        results.push({ index: i, method, value: unwrapEnvelope(raw) });
        if (delayMs > 0 && i + 1 < steps.length) await sleep(delayMs);
      }
      return { ok: true, completedSteps: steps.length, totalSteps: steps.length, results };
    },
  });

  Object.defineProperty(computer, "cropZoomRegion", {
    enumerable: true,
    value: ({ screenWidth, screenHeight, focusX, focusY, zoomFactor = 3 }) => {
      const sw = Math.max(1, Math.round(screenWidth));
      const sh = Math.max(1, Math.round(screenHeight));
      const z = Math.max(1.5, Math.min(6, zoomFactor));
      const cw = Math.max(64, Math.min(sw, Math.round(sw / z)));
      const ch = Math.max(64, Math.min(sh, Math.round(sh / z)));
      const ox = Math.max(0, Math.min(sw - cw, Math.round(focusX - cw / 2)));
      const oy = Math.max(0, Math.min(sh - ch, Math.round(focusY - ch / 2)));
      return {
        originX: ox,
        originY: oy,
        width: cw,
        height: ch,
        zoomFactor: z,
        toScreen: (cx, cy) => [
          Math.round(ox + Math.max(0, Math.min(1, cx / (cw * z))) * cw),
          Math.round(oy + Math.max(0, Math.min(1, cy / (ch * z))) * ch),
        ],
      };
    },
  });

  Object.defineProperty(computer, "highlightScreen", {
    enumerable: true,
    value: async (args = {}) => unwrapEnvelope(await call("highlight_screen", args)),
  });

  Object.defineProperty(computer, "showGuide", {
    enumerable: true,
    value: async (args = {}) => unwrapEnvelope(await call("show_guide", args)),
  });

  Object.defineProperty(computer, "clearOverlay", {
    enumerable: true,
    value: async (args = {}) => unwrapEnvelope(await call("clear_overlay", args)),
  });
}
