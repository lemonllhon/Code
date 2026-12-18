import assert from "node:assert/strict";
import test from "node:test";
import { ToolDeadline } from "./timeout.js";

test("X07 ToolDeadline.pulse renews idle timeout across heartbeats while honoring maxTotalTimeoutMs ceiling", async () => {
  const deadline = new ToolDeadline(80);
  let expiredAt: number | undefined;
  const startedAt = Date.now();
  deadline.start(() => {
    expiredAt = Date.now() - startedAt;
  });

  // 连续心跳让任务安全越过单次 80ms 空闲超时，但受 180ms 总墙钟上限约束
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(deadline.pulse(180), true);
  assert.equal(expiredAt, undefined);

  await new Promise((r) => setTimeout(r, 55));
  assert.equal(expiredAt, undefined, "should not expire while progress heartbeats renew deadline");
  assert.equal(deadline.pulse(180), true);

  await new Promise((r) => setTimeout(r, 120));
  assert.ok(expiredAt !== undefined, "must still expire once total cap is exceeded");
  assert.ok(expiredAt >= 150, `expected expiry near total cap, got ${expiredAt}ms`);
  deadline.clear();
});
