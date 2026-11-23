import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { PluginWorkerTransport } from "./transport.js";
import { PluginChildOwner } from "./child-owner.js";

test("an operation stops only its registered subtree and shares physical cleanup with dispose", async () => {
  const gate = Promise.withResolvers<void>();
  const ended: number[] = [];
  const owner = new PluginChildOwner(async (pid) => {
    ended.push(pid);
    await gate.promise;
  });
  owner.started(123456);
  await owner.stop(123457);
  let settled = false;
  const stopping = owner.stop(123456).then(() => {
    settled = true;
  });
  const closing = owner.close();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  assert.deepEqual(ended, [123456]);
  gate.resolve();
  await Promise.all([stopping, closing]);
  assert.deepEqual(ended, [123456]);
});

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
test(
  "worker can reap an imported desktop subtree through its original parent owner before dispose",
  { timeout: 15000 },
  async (t) => {
    const grand = "process.send(process.pid);setInterval(()=>{},1000)";
    const root = `const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',${JSON.stringify(grand)}],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});c.once('message',id=>process.send(id));setInterval(()=>{},1000)`;
    const worker = new Worker(
      `const {parentPort}=require('node:worker_threads');const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,['-e',${JSON.stringify(root)}],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
    parentPort.postMessage({kind:'child-start',id:child.pid});
    child.once('message',grand=>{ parentPort.postMessage({kind:'fixture-ready',root:child.pid,grand}); parentPort.postMessage({kind:'child-stop',id:child.pid}); });
    parentPort.on('message',m=>{ if(m.kind==='child-stopped')parentPort.postMessage({kind:'fixture-stopped',failed:m.failed}); if(m.kind==='dispose')process.exit(0); });`,
      { eval: true, stdout: true, stderr: true, execArgv: [] },
    );
    const ready = new Promise<{ root: number; grand: number }>((resolve) =>
      worker.on("message", (m) => {
        if (m.kind === "fixture-ready") resolve(m);
      }),
    );
    const stopped = new Promise<boolean>((resolve) =>
      worker.on("message", (m) => {
        if (m.kind === "fixture-stopped") resolve(Boolean(m.failed));
      }),
    );
    const transport = new PluginWorkerTransport(
      "fixture",
      undefined,
      undefined,
      undefined,
      undefined,
      { worker },
    );
    t.after(() => transport.dispose());
    const pids = await ready;
    assert.equal(await stopped, false);
    assert.equal(alive(pids.root), false);
    assert.equal(alive(pids.grand), false);
    assert.notEqual(worker.threadId, -1);
  },
);
for (const crash of [false, true])
  test(
    `worker ${crash ? "crash" : "dispose"} reaps its CLI grandchildren`,
    { timeout: 15_000 },
    async (t) => {
      const grandSource = "process.send(process.pid);setInterval(()=>{},1000)";
      const rootSource = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',${JSON.stringify(grandSource)}],{stdio:['ignore','ignore','ignore','ipc']});child.once('message',grand=>process.send({grand}));setInterval(()=>{},1000);`;
      const worker = new Worker(
        `const {parentPort}=require('node:worker_threads');const {spawn}=require('node:child_process');
      const child=spawn(process.execPath,['-e',${JSON.stringify(rootSource)}],{stdio:['ignore','ignore','ignore','ipc']});
      parentPort.postMessage({kind:'child-start',id:child.pid});
      child.once('message',({grand})=>parentPort.postMessage({kind:'fixture-ready',root:child.pid,grand}));
      parentPort.on('message',m=>{if(m.kind==='dispose')process.exit(0);if(m.kind==='fixture-crash')process.exit(2)});`,
        { eval: true, stdout: true, stderr: true, execArgv: [] },
      );
      const ready = new Promise<{ root: number; grand: number }>((resolve) =>
        worker.on("message", (m) => {
          if (m.kind === "fixture-ready") resolve(m);
        }),
      );
      const transport = new PluginWorkerTransport(
        "fixture",
        undefined,
        undefined,
        undefined,
        undefined,
        { worker },
      );
      const pids = await ready;
      t.after(async () => {
        for (const pid of [pids.grand, pids.root])
          if (alive(pid)) {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              /* fixture already exited */
            }
          }
        await transport.dispose().catch(() => {});
      });
      if (crash) {
        const exiting = once(worker, "exit");
        worker.postMessage({ kind: "fixture-crash" });
        await exiting;
        await assert.rejects(transport.dispose());
      } else await transport.dispose();
      assert.equal(alive(pids.grand), false, "CLI grandchild survived owner shutdown");
      assert.equal(alive(pids.root), false);
    },
  );
