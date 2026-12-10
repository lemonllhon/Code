import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";
import { LCodeAgentProcessManager } from "./lcodeAgentProcessManager.js";

// 夹具方法名不属于协议方法联合类型，仅用于让测试进程挂住请求。
const neverMethod = "fixture/never" as Parameters<LCodeProtocolClient["request"]>[0];

/** 探针方法（runtime/capabilities）正常应答，fixture/never 永不应答。 */
const responsiveScript = `
const lines=require('node:readline').createInterface({input:process.stdin});
lines.on('line',line=>{const m=JSON.parse(line);
  if(m.method==='fixture/never')return;
  if(m.method)process.stdout.write(JSON.stringify({id:m.id,result:{pid:process.pid}})+'\\n');
});
lines.on('close',()=>process.exit(0));`;

/** 任何请求都不应答，探针同样超时。 */
const muteScript = `
require('node:readline').createInterface({input:process.stdin}).on('close',()=>process.exit(0));`;

function createManager(
  script: string,
  options: { requestTimeoutMs: number; onCleanup?: () => void },
) {
  return new LCodeAgentProcessManager({
    lane: "plugin",
    idleTimeoutMs: 60_000,
    requestTimeoutMs: options.requestTimeoutMs,
    commandResolver: () => ({ command: process.execPath, args: ["-e", script] }),
    onProcessCleanupCompleted: async () => {
      options.onCleanup?.();
    },
  });
}

test("命令超时但探针成功时保留进程，后续命令复用同一 client", { timeout: 15_000 }, async (t) => {
  let cleanedUp = false;
  const manager = createManager(responsiveScript, {
    requestTimeoutMs: 150,
    onCleanup: () => {
      cleanedUp = true;
    },
  });
  t.after(async () => {
    await manager.disposeAllAndWait();
  });
  const workspace = { workspacePath: process.cwd(), workspaceIdentity: "timeout-probe-alive" };
  const client = await manager.getClient(workspace);

  await assert.rejects(
    client.request(neverMethod, {}, undefined, { timeoutMs: 150 }),
    /timed out/i,
  );
  // 探针是一次真实往返；给 I/O 让出时间，而不是用延时掩盖同步问题。
  await new Promise((resolve) => setTimeout(resolve, 300));

  assert.equal(client.isDisposed, false);
  assert.equal(cleanedUp, false);
  assert.equal(await manager.getClient(workspace), client);
});

test(
  "命令超时且探针失败时回收进程树，下一次 getClient 重新拉起",
  { timeout: 15_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const cleanedUp = Promise.withResolvers<void>();
    const manager = createManager(muteScript, {
      requestTimeoutMs: 100,
      onCleanup: () => {
        cleanedUp.resolve();
      },
    });
    t.after(async () => {
      await manager.disposeAllAndWait();
    });
    const workspace = { workspacePath: process.cwd(), workspaceIdentity: "timeout-probe-stale" };
    const client = await manager.getClient(workspace);

    const rejected = assert.rejects(
      client.request(neverMethod, {}, undefined, { timeoutMs: 100 }),
      /timed out/i,
    );
    t.mock.timers.tick(100);
    await rejected;
    // 探针自身 5 秒上限；超过后判定 stale 并回收。
    t.mock.timers.tick(5_000);
    await cleanedUp.promise;

    assert.equal(client.isDisposed, true);
    const next = await manager.getClient(workspace);
    assert.notEqual(next, client);
  },
);
