import {
  runtimeMemoryBudget,
  readRuntimeMemorySnapshot,
  RuntimeMemoryBudgetError,
  RUNTIME_MEMORY_SYSTEM_HEADROOM_BYTES,
  createBoundedWorker,
} from "@lcode/shared/node";
import type { NodeReplRequestMeta, NodeReplRunResult } from "@lcode/core/repl";
import type { NodeReplCuaBrokerConnection } from "./cua-bridge.js";

const MEMORY_SAMPLE_INTERVAL_MS = 100;

export interface NodeReplWorkerExecuteInput {
  code: string;
  requestMeta: NodeReplRequestMeta;
  signal: AbortSignal;
  syncTimeoutMs: number;
  cuaBroker?: NodeReplCuaBrokerConnection;
}

export interface NodeReplWorkerDeps {
  acquireLease?: typeof runtimeMemoryBudget.acquire;
  createWorker?: typeof createBoundedWorker;
  readMemorySnapshot?: typeof readRuntimeMemorySnapshot;
}

export async function executeJsInWorker(
  input: NodeReplWorkerExecuteInput,
  deps: NodeReplWorkerDeps = {},
): Promise<NodeReplRunResult> {
  if (input.signal.aborted) throw input.signal.reason;
  const acquireLease = deps.acquireLease ?? runtimeMemoryBudget.acquire.bind(runtimeMemoryBudget);
  const spawnWorker = deps.createWorker ?? createBoundedWorker;
  const readSnapshot = deps.readMemorySnapshot ?? readRuntimeMemorySnapshot;
  const memoryLease = await acquireLease("repl-worker", {
    nodeOptions: process.env.NODE_OPTIONS,
  });
  if (input.signal.aborted) {
    memoryLease.release();
    throw input.signal.reason;
  }
  const data: Omit<NodeReplWorkerExecuteInput, "signal"> = {
    code: input.code,
    requestMeta: input.requestMeta,
    syncTimeoutMs: input.syncTimeoutMs,
    cuaBroker: input.cuaBroker,
  };
  let worker: ReturnType<typeof createBoundedWorker>;
  try {
    worker = spawnWorker({
      moduleUrl: new URL("./executor-worker.js", import.meta.url).href,
      data,
      heapMb: memoryLease.heapMb,
      maxMessageBytes: 40 * 1024 * 1024,
    });
  } catch (error) {
    memoryLease.release();
    throw error;
  }
  return await new Promise<NodeReplRunResult>((resolveRun, rejectRun) => {
    let settled = false;
    const cleanup = () => {
      clearInterval(memoryMonitor);
      input.signal.removeEventListener("abort", onAbort);
      worker.removeAllListeners();
    };
    const finish = (error?: unknown, result?: NodeReplRunResult) => {
      if (settled) return;
      settled = true;
      // 原因：此前 worker.terminate() 拒绝分支未调用 memoryLease.release()，会导致并发槽位与内存预留永久泄漏。
      // 修复依据：在 terminate() 成功与拒绝两条分支均执行 cleanup() 与 memoryLease.release()，保留原错误语义。
      void worker.terminate().then(
        () => {
          cleanup();
          memoryLease.release();
          if (error !== undefined) rejectRun(error);
          else if (result) resolveRun(result);
          else rejectRun(new Error("node_repl worker returned no result"));
        },
        (terminateError) => {
          cleanup();
          memoryLease.release();
          rejectRun(error ?? terminateError);
        },
      );
    };
    let sampling = false;
    // ArrayBuffer/native 不计入 V8 堆，执行期间还要观察 cgroup/系统余量；主线程可中止阻塞中的 Worker。
    const memoryMonitor = setInterval(() => {
      if (sampling || settled) return;
      sampling = true;
      void readSnapshot()
        .then(
          (snapshot) => {
            if (!settled && snapshot.availableBytes < RUNTIME_MEMORY_SYSTEM_HEADROOM_BYTES)
              finish(new RuntimeMemoryBudgetError("repl-worker"));
          },
          (error) => finish(error),
        )
        .finally(() => {
          sampling = false;
        });
    }, MEMORY_SAMPLE_INTERVAL_MS);
    memoryMonitor.unref();
    const onAbort = () => finish(input.signal.reason ?? new DOMException("aborted", "AbortError"));
    input.signal.addEventListener("abort", onAbort, { once: true });
    worker.once("message", (message: unknown) => finish(undefined, message as NodeReplRunResult));
    worker.once("error", finish);
    worker.once("exit", (code) => {
      if (!settled)
        finish(new Error(`node_repl worker exited before returning a result (${code})`));
    });
    if (input.signal.aborted) onAbort();
  });
}
