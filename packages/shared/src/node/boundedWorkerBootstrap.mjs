export const BOUNDED_WORKER_COMMAND = "--lcode-bounded-worker";

// 同时用于普通 Node/Electron Node 和 SEA 的早期入口。源码和 capability 只从私有 IPC 接收。
export const BOUNDED_WORKER_BOOTSTRAP = String.raw`
const { Worker } = require("node:worker_threads");
let worker, started = false, delivery = Promise.resolve();
// 大结果尚在 IPC 队列时 Worker 已可正常退出；必须等待发送回调，不能丢掉结果或错误。
const send = value => {
  delivery = delivery.then(() => new Promise(resolve => {
    if (!process.connected) { resolve(); return; }
    try { process.send(value, () => resolve()); } catch { resolve(); }
  }));
  return delivery;
};
const failure = error => send({kind:"error",name:String(error.name || "Error").slice(0,128),message:String(error.message || "Execution failed").slice(0,2000),code:typeof error.code === "string" ? error.code.slice(0,128) : undefined});
const fits = (root, limit) => {
  let bytes = 0, nodes = 0; const ancestors = new Set();
  const visit = (value, depth) => {
    if (++nodes > 100000 || depth > 32) throw new Error("Execution result exceeds its transfer budget");
    if (typeof value === "string") bytes += Buffer.byteLength(value);
    else if (value && typeof value === "object") {
      if (ArrayBuffer.isView(value)) bytes += value.buffer.byteLength;
      else if (value instanceof ArrayBuffer) bytes += value.byteLength;
      else {
        if (ancestors.has(value)) throw new Error("Execution result contains a circular object");
        ancestors.add(value);
        if (value instanceof Map) for (const [key,item] of value) { visit(key,depth+1); visit(item,depth+1); }
        else if (value instanceof Set) for (const item of value) visit(item,depth+1);
        else for (const key of Object.keys(value)) { bytes += Buffer.byteLength(key) + 8; visit(value[key],depth+1); }
        ancestors.delete(value);
      }
    } else bytes += 8;
    if (bytes > limit) throw new Error("Execution result exceeds its transfer budget");
  };
  visit(root,0);
};
const stop = () => { if (worker) void worker.terminate().finally(() => process.exit(0)); else process.exit(0); };
process.once("disconnect", stop);
process.once("SIGTERM", stop);
process.once("message", (input) => {
  if (started || !input || input.version !== 1 || !Number.isInteger(input.heapMb) || input.heapMb < 1 || input.heapMb > 8192 || !Number.isSafeInteger(input.maxMessageBytes) || input.maxMessageBytes < 1 || input.maxMessageBytes > 64*1024*1024) { process.exitCode = 1; process.disconnect(); return; }
  started = true;
  try {
    if (require("node:v8").getHeapStatistics().heap_size_limit > (input.heapMb + 64) * 1024 * 1024) throw new Error("Isolated process heap does not match its execution budget");
    worker = new Worker(input.source === undefined ? new URL(input.moduleUrl) : input.source, {
      eval: input.source !== undefined, workerData: input.data, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: input.heapMb, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
    });
    worker.on("message", value => {
      try {
        fits(value, input.maxMessageBytes);
        send({ kind: "message", value });
      } catch (error) { void failure(error).finally(stop); }
    });
    worker.once("error", failure);
    worker.once("exit", code => { void delivery.finally(() => { process.exitCode = code; if (process.connected) process.disconnect(); }); });
  } catch (error) { void failure(error).finally(() => { process.exitCode = 1; if (process.connected) process.disconnect(); }); }
});
if (!process.send || !process.connected) process.exitCode = 1;
else send({kind:"online"});
`;
