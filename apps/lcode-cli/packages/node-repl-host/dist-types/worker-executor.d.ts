import { runtimeMemoryBudget, readRuntimeMemorySnapshot, createBoundedWorker } from "@lcode/shared/node";
import type { NodeReplRequestMeta, NodeReplRunResult } from "@lcode/core/repl";
import type { NodeReplCuaBrokerConnection } from "./cua-bridge.js";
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
export declare function executeJsInWorker(input: NodeReplWorkerExecuteInput, deps?: NodeReplWorkerDeps): Promise<NodeReplRunResult>;
//# sourceMappingURL=worker-executor.d.ts.map