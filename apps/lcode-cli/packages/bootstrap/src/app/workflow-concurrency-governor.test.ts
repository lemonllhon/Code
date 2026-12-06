import assert from "node:assert/strict";
import test from "node:test";
import {
  createTraceId,
  ModelTransportKind,
  type ModelId,
  type ModelProviderId,
} from "@lcode/contracts";
import { createWorkflowConcurrencyGovernor } from "./workflow-concurrency-governor.js";

test("subagent admitting gate enforces AIMD cap and Retry-After cooldown while main observer never blocks", async () => {
  let clock = 1_000;
  let scheduledWake: (() => void) | undefined;
  let scheduledDelay: number | undefined;
  const governor = createWorkflowConcurrencyGovernor({
    ceiling: 2,
    now: () => clock,
    schedule: (callback, delayMs) => {
      scheduledWake = callback;
      scheduledDelay = delayMs;
      return () => {
        scheduledWake = undefined;
      };
    },
  });
  const model = { providerId: "oauth:test", modelId: "model-a" };
  const subagentAdmission = governor.admitting("subagent:sess-1");
  const mainObserver = governor.observer();

  // 占满 ceiling=2 个槽位后，第 3 个并发子代理请求必须排队等待。
  const ticket1 = subagentAdmission.tryAcquire!({ model });
  const ticket2 = subagentAdmission.tryAcquire!({ model });
  assert.ok(ticket1);
  assert.ok(ticket2);
  assert.equal(subagentAdmission.tryAcquire!({ model }), undefined);

  let thirdAdmitted = false;
  const thirdPromise = subagentAdmission.acquire({ model }).then((ticket) => {
    thirdAdmitted = true;
    return ticket;
  });
  await Promise.resolve();
  assert.equal(thirdAdmitted, false);

  // 排队中的第 4 个子代理若被取消，立即出队并不阻塞第 3 个。
  const abortController = new AbortController();
  const fourthPromise = subagentAdmission.acquire({ model, signal: abortController.signal });
  abortController.abort(new Error("child cancelled"));
  await assert.rejects(fourthPromise, /child cancelled/u);

  // 主代理 observer 始终立即放行，不被子代理流量阻塞。
  const mainTicket = mainObserver.tryAcquire!({ model });
  assert.ok(mainTicket);

  // 主代理撞到 429 并带 Retry-After 后，共享桶立即降容并进入冷却，子代理释放后仍需等待冷却结束。
  mainTicket.publish({
    type: "model_retry_scheduled",
    timestamp: new Date(clock).toISOString(),
    traceId: createTraceId(),
    requestId: "req-1",
    providerId: model.providerId as ModelProviderId,
    modelId: model.modelId as ModelId,
    transport: ModelTransportKind.Http,
    attempt: 1,
    nextAttempt: 2,
    maxAttempts: 3,
    delayMs: 500,
    retryAfterMs: 500,
    reason: "rate_limited",
    message: "429 rate limited",
  });
  ticket1.release();
  ticket2.release();
  await Promise.resolve();
  assert.equal(thirdAdmitted, false);
  assert.equal(scheduledDelay, 500);
  assert.ok(scheduledWake);

  // 冷却到期后排队中的子代理自动获批。
  clock += 500;
  scheduledWake!();
  const ticket3 = await thirdPromise;
  assert.equal(thirdAdmitted, true);
  ticket3.release();
});
