import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { RuntimeMemoryBudgetError } from "@lcode/shared/node";
import { executeJsInWorker } from "./worker-executor.js";
import { createNodeReplMcpRuntime } from "./server.js";

class FakeWorker extends EventEmitter {
  constructor(private readonly terminateImpl: () => Promise<number>) {
    super();
  }
  terminate(): Promise<number> {
    return this.terminateImpl();
  }
}

test("executeJsInWorker releases memoryLease even when worker.terminate rejects", async () => {
  let releases = 0;
  const fakeWorker = new FakeWorker(async () => {
    throw new Error("terminate IPC already closed");
  });

  const promise = executeJsInWorker(
    {
      code: "1 + 1",
      requestMeta: {},
      signal: new AbortController().signal,
      syncTimeoutMs: 5_000,
    },
    {
      acquireLease: async () => ({
        heapMb: 192,
        release: () => {
          releases += 1;
        },
      }),
      createWorker: () => fakeWorker as never,
      readMemorySnapshot: async () => ({
        limitBytes: 16 * 1024 * 1024 * 1024,
        availableBytes: 8 * 1024 * 1024 * 1024,
      }),
    },
  );

  // Trigger worker error -> finish() -> worker.terminate() rejects
  queueMicrotask(() => {
    fakeWorker.emit("error", new Error("worker crashed"));
  });

  await assert.rejects(promise, /worker crashed/);
  assert.equal(releases, 1, "memoryLease.release must be called exactly once on terminate failure");
});

test("createNodeReplMcpRuntime enriches RuntimeMemoryBudgetError with structured reason and MiB diagnostics", async () => {
  const runtime = createNodeReplMcpRuntime({
    executeJs: async () => {
      throw new RuntimeMemoryBudgetError("repl-worker", "worker-concurrency", {
        limitBytes: 16_384 * 1024 * 1024,
        availableBytes: 2_048 * 1024 * 1024,
        hostRssBytes: 1_024 * 1024 * 1024,
        pendingBytes: 256 * 1024 * 1024,
        reservedBytes: 512 * 1024 * 1024,
        headroomBytes: 1_024 * 1024 * 1024,
        capacityBytes: 1_024 * 1024 * 1024,
        requestedHeapMb: 192,
        minimumReservationBytes: 320 * 1024 * 1024,
        observedAgentCount: 2,
        agentGrowthReserveBytes: 256 * 1024 * 1024,
      });
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "worker-executor-test", version: "1" });
  try {
    await Promise.all([runtime.server.connect(serverTransport), client.connect(clientTransport)]);
    await assert.rejects(
      () => client.callTool({ name: "js", arguments: { code: "1+1" } }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Runtime memory budget is insufficient for repl-worker\./);
        assert.match(error.message, /reason=worker-concurrency/);
        assert.match(error.message, /availMiB=2048/);
        assert.match(error.message, /reqHeapMiB=192/);
        return true;
      },
    );
  } finally {
    await client.close();
    runtime.dispose();
  }
});
