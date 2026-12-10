import assert from "node:assert/strict";
import test from "node:test";
import { createGitRefreshScheduler } from "./gitRefreshScheduler.js";

test("慢 Git 刷新串行且合并在途事件，已完成结果不会被新事件饿死", async () => {
  const pending: Array<(value: number) => void> = [];
  const inputs: boolean[] = [];
  const values: number[] = [];
  const scheduler = createGitRefreshScheduler({
    read: (extended: boolean) => {
      inputs.push(extended);
      return new Promise<number>((resolve) => pending.push(resolve));
    },
    onStart: () => {},
    onResult: (value: number) => values.push(value),
    onError: () => assert.fail("unexpected error"),
  });
  scheduler.request(false);
  scheduler.request(true);
  scheduler.request(false);
  assert.deepEqual(inputs, [false]);
  pending.shift()!(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(values, [1]);
  assert.deepEqual(inputs, [false, true]);
  pending.shift()!(2);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(values, [1, 2]);
  scheduler.dispose();
});

test("切换所有者释放 scheduler 后忽略迟到响应和待处理刷新", async () => {
  let finish!: (value: number) => void;
  let starts = 0;
  const scheduler = createGitRefreshScheduler({
    read: () =>
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
    onStart: () => {
      starts++;
    },
    onResult: () => assert.fail("stale result"),
    onError: () => assert.fail("stale error"),
  });
  scheduler.request(false);
  scheduler.request(true);
  scheduler.dispose();
  finish(1);
  await new Promise<void>((resolve) => setImmediate(resolve));
  scheduler.request(false);
  assert.equal(starts, 1);
});

test("配置 minIntervalMs 后合并高频后台非扩展刷新，但首次和 extended=true 零延迟直通", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  const inputs: boolean[] = [];
  const scheduler = createGitRefreshScheduler({
    minIntervalMs: 400,
    read: async (extended: boolean) => {
      inputs.push(extended);
      return inputs.length;
    },
    onStart: () => {},
    onResult: () => {},
    onError: () => assert.fail("unexpected error"),
  });

  // 首次读取立即执行
  scheduler.request(false);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(inputs, [false]);

  // 冷却期内连续触发非扩展刷新：合批延迟，不立即重跑
  scheduler.request(false);
  scheduler.request(false);
  await Promise.resolve();
  assert.deepEqual(inputs, [false]);

  // 未满 400ms 时仍不触发
  t.mock.timers.tick(399);
  await Promise.resolve();
  assert.deepEqual(inputs, [false]);

  // 满 400ms 后仅补跑一次
  t.mock.timers.tick(1);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(inputs, [false, false]);

  // 冷却期内收到 extended=true 必须立即突破冷却直通
  scheduler.request(true);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(inputs, [false, false, true]);
  scheduler.dispose();
});
