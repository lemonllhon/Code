import assert from "node:assert/strict";
import test from "node:test";
import {
  createBoundedWorker,
  resolveBoundedWorkerArguments,
  type BoundedWorkerOptions,
} from "./boundedWorker.js";
import { BOUNDED_WORKER_BOOTSTRAP, BOUNDED_WORKER_COMMAND } from "./boundedWorkerBootstrap.mjs";

test("Electron and runtimes without SEA capability use the ordinary bounded entry", () => {
  const ordinary = ["-e", BOUNDED_WORKER_BOOTSTRAP];
  assert.deepEqual(
    resolveBoundedWorkerArguments({
      electron: "fixture",
      getBuiltinModule: () => {
        throw new Error("Electron must not probe SEA");
      },
    }),
    ordinary,
  );
  assert.deepEqual(resolveBoundedWorkerArguments({}), ordinary);
  assert.deepEqual(resolveBoundedWorkerArguments({ getBuiltinModule: () => undefined }), ordinary);
  assert.deepEqual(
    resolveBoundedWorkerArguments({ getBuiltinModule: () => ({ isSea: () => false }) }),
    ordinary,
  );
});

test("a real SEA capability keeps the special early entry", () => {
  assert.deepEqual(
    resolveBoundedWorkerArguments({
      getBuiltinModule: (name: string) => {
        assert.equal(name, "node:sea");
        return { isSea: () => true };
      },
    }),
    [BOUNDED_WORKER_COMMAND],
  );
});

async function run(options: BoundedWorkerOptions): Promise<unknown> {
  const worker = createBoundedWorker(options);
  try {
    return await new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", (code) => reject(new Error(`Worker exited without result (${code})`)));
    });
  } finally {
    await worker.terminate();
  }
}
const success = 'require("node:worker_threads").parentPort.postMessage(42);';

test(
  "Worker 即时结束也必须先交付大结果，不能以 exit 0 掩盖未 flush 的 IPC",
  { timeout: 10_000 },
  async () => {
    const size = 34 * 1024 * 1024;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await run({
        heapMb: 256,
        maxMessageBytes: 40 * 1024 * 1024,
        data: size,
        source:
          'const {parentPort,workerData}=require("node:worker_threads");parentPort.postMessage("x".repeat(workerData));',
      });
      assert.equal(typeof result, "string");
      assert.equal((result as string).length, size);
    }
  },
);

test("Electron executes a bounded worker without probing an unavailable SEA module", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(process.versions, "electron");
  Object.defineProperty(process.versions, "electron", { configurable: true, value: "fixture" });
  t.after(() => {
    if (previous) Object.defineProperty(process.versions, "electron", previous);
    else Reflect.deleteProperty(process.versions, "electron");
  });
  const getBuiltinModule = process.getBuiltinModule;
  t.mock.method(process, "getBuiltinModule", (name: string) => {
    if (name === "node:sea") throw new Error("SEA is unavailable in this Electron fixture");
    return getBuiltinModule(name);
  });
  assert.equal(await run({ heapMb: 64, data: {}, source: success }), 42);
});

test(
  "high parent heap options cannot enlarge the isolated execution heap",
  { timeout: 10_000 },
  async (t) => {
    const previous = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS =
      "--max-old-space-size=4096 --max-semi-space-size=256 --max-old-space-size-percentage=80";
    t.after(() => {
      if (previous === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = previous;
    });
    const result = (await run({
      heapMb: 128,
      data: {},
      source:
        'require("node:worker_threads").parentPort.postMessage({limit:require("node:v8").getHeapStatistics().heap_size_limit,nodeOptions:process.env.NODE_OPTIONS});',
    })) as { limit: number; nodeOptions: string };
    assert.ok(result.limit >= 128 * 1024 * 1024 && result.limit <= 192 * 1024 * 1024);
    assert.equal(result.nodeOptions, "--max-old-space-size=128 --max-semi-space-size=16");
  },
);

test(
  "real execution OOM is contained and a following execution succeeds",
  { timeout: 15_000 },
  async () => {
    await assert.rejects(
      run({
        heapMb: 32,
        data: {},
        source: 'const retained=[];while(true)retained.push(new Array(100000).fill("retained"));',
      }),
      /heap|memory|exited/i,
    );
    assert.equal(await run({ heapMb: 64, data: {}, source: success }), 42);
  },
);

test(
  "oversized or unserializable results fail before reaching the Agent",
  { timeout: 10_000 },
  async () => {
    for (const source of [
      'require("node:worker_threads").parentPort.postMessage("x".repeat(10000));',
      'const x={};x.self=x;require("node:worker_threads").parentPort.postMessage(x);',
      'require("node:worker_threads").parentPort.postMessage(new Uint8Array(new ArrayBuffer(10000),0,1));',
    ]) {
      await assert.rejects(
        run({ heapMb: 64, maxMessageBytes: 1024, data: {}, source }),
        /transfer budget|circular/i,
      );
    }
    assert.equal(await run({ heapMb: 64, data: {}, source: success }), 42);
  },
);

test(
  "termination closes a busy execution process and is idempotent",
  { timeout: 10_000 },
  async () => {
    const worker = createBoundedWorker({
      heapMb: 64,
      data: {},
      source: 'require("node:worker_threads").parentPort.postMessage("ready");while(true){}',
    });
    await new Promise<void>((resolve, reject) => {
      worker.once("message", () => resolve());
      worker.once("error", reject);
    });
    const [first, second] = await Promise.all([worker.terminate(), worker.terminate()]);
    assert.equal(first, second);
    assert.equal(await run({ heapMb: 64, data: {}, source: success }), 42);
  },
);

test(
  "an inherited diagnostic pipe cannot delay execution termination",
  { timeout: 5000 },
  async (t) => {
    const worker = createBoundedWorker({
      heapMb: 64,
      data: {},
      source: `const child = require("node:child_process").spawn(process.execPath,
        ["-e", "process.send('ready');setTimeout(() => {}, 10000)"], {stdio:["ignore","ignore","inherit","ipc"]});
        const {parentPort}=require("node:worker_threads");
        child.once("message", () => parentPort.postMessage(child.pid));
        child.once("error", error => { throw error; });
        parentPort.on("message", () => {});`,
    });
    const pid = await new Promise<number>((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    t.after(async () => {
      await worker.terminate();
      try {
        process.kill(pid);
      } catch {
        /* 夹具可能已结束，仅清理本次创建的进程。 */
      }
    });
    assert.doesNotThrow(() => process.kill(pid, 0));
    await worker.terminate();
    assert.equal(await run({ heapMb: 64, data: {}, source: success }), 42);
  },
);
