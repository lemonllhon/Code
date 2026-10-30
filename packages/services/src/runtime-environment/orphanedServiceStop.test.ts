import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ManagedServiceProcessIdentity,
  ManagedServiceReceipt,
  RuntimeEnvironmentRecord,
} from "@lcode/shared";
import { createRuntimeEnvironmentStore } from "./adapters/store.js";
import type { ServiceProcessPort } from "./app/ports.js";
import {
  startManagedService,
  stopManagedService,
  type ServiceStageContext,
} from "./app/serviceStage.js";

const RECORD: RuntimeEnvironmentRecord = {
  environmentId: "e".repeat(32),
  scope: { workspacePath: "C:/proj" },
  purpose: "worktree",
  status: "ready",
  currentRevision: 1,
  createdAt: "2026-10-05T00:00:00.000Z",
  updatedAt: "2026-10-05T00:00:00.000Z",
};
const DEFINITION = {
  serviceId: "dev-server",
  purpose: "project dev server",
  argv: ["pnpm", "dev"],
  cwd: "C:/proj",
  ports: [5173],
};

type OrphanTerminateParams = Parameters<
  NonNullable<ServiceProcessPort["terminateOrphanedTree"]>
>[0];

function fakeProcesses(
  options: {
    urls?: string[];
    stopConfirms?: boolean;
    orphan?: { settled: boolean; reason?: string; onTerminate?: () => Promise<void> };
  } = {},
) {
  const exits: Array<(exitCode: number) => Promise<void>> = [];
  const calls = { starts: 0, stops: 0, orphanTerminations: 0 };
  const orphanReceipts: Array<OrphanTerminateParams["receipt"]> = [];
  const orphan = options.orphan;
  const port: ServiceProcessPort = {
    start: async () => {
      calls.starts++;
      return { pid: 4242, urls: options.urls ?? ["http://127.0.0.1:5173"] };
    },
    stop: async () => {
      calls.stops++;
      return options.stopConfirms === false ? undefined : { exitCode: 0 };
    },
    onExit: (
      _key: { environmentId: string; serviceId: string; generation: number },
      callback: (exitCode: number) => Promise<void>,
    ) => {
      exits.push(callback);
    },
    ...(orphan
      ? {
          terminateOrphanedTree: async (params: OrphanTerminateParams) => {
            calls.orphanTerminations++;
            orphanReceipts.push(params.receipt);
            await orphan.onTerminate?.();
            return { settled: orphan.settled, reason: orphan.reason };
          },
        }
      : {}),
  };
  return { calls, exits, orphanReceipts, port };
}

async function fixture(
  action: (
    context: ServiceStageContext,
    process: ReturnType<typeof fakeProcesses>,
  ) => Promise<void>,
  options: Parameters<typeof fakeProcesses>[0] = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "lcode-m3-orphan-stop-"));
  try {
    const store = createRuntimeEnvironmentStore(dir);
    await store.saveEnvironment(RECORD);
    const process = fakeProcesses(options);
    await action(
      {
        store,
        processes: process.port,
        probe: async () => true,
        stamp: () => new Date().toISOString(),
      },
      process,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const latest = (context: ServiceStageContext) =>
  context.store.readServiceReceipt(RECORD.environmentId, DEFINITION.serviceId);

const STUCK_TREE: ManagedServiceProcessIdentity[] = [
  { parentPid: 25550, pid: 25552, startTime: "windows-utc-us:13377314000000000" },
];

function seedStuckReceipt(tree?: ManagedServiceProcessIdentity[]): ManagedServiceReceipt {
  return {
    environmentId: RECORD.environmentId,
    revision: RECORD.currentRevision,
    serviceId: DEFINITION.serviceId,
    generation: 3,
    state: "running",
    urls: ["http://127.0.0.1:5173"],
    pid: 25552,
    startedAt: RECORD.createdAt,
    ...(tree?.length ? { healthCheckedAt: RECORD.updatedAt, tree } : {}),
  };
}

test("orphaned takeover stop settles an unowned receipt via persisted tree identity", async () => {
  await fixture(
    async (context, process) => {
      await context.store.saveServiceReceipt(seedStuckReceipt(STUCK_TREE));
      const result = await stopManagedService(context, RECORD, DEFINITION.serviceId);
      assert.equal(result.status, "stopped");
      assert.equal(process.calls.orphanTerminations, 1);
      assert.equal(process.orphanReceipts[0]?.pid, 25552);
      assert.equal(process.orphanReceipts[0]?.tree?.[0]?.pid, 25552);
      const receipt = await latest(context);
      assert.equal(receipt?.state, "stopped");
      assert.ok(receipt?.stoppedAt);
      assert.deepEqual(receipt?.urls, []);
      assert.equal(receipt?.tree?.[0]?.pid, 25552);
      const again = await stopManagedService(context, RECORD, DEFINITION.serviceId);
      assert.equal(again.status, "notRunning");
      assert.equal(process.calls.orphanTerminations, 1);
      const started = await startManagedService(context, RECORD, DEFINITION);
      assert.equal(started.status, "started");
      assert.equal(started.receipt?.generation, 4);
    },
    { orphan: { settled: true } },
  );
});

test("legacy receipt without a tree preserves its generation when the adapter cannot prove exit", async () => {
  await fixture(
    async (context, process) => {
      await context.store.saveServiceReceipt(seedStuckReceipt());
      const result = await stopManagedService(context, RECORD, DEFINITION.serviceId);
      assert.equal(result.status, "stopFailed");
      assert.equal(process.calls.orphanTerminations, 1);
      assert.deepEqual(process.orphanReceipts[0]?.tree, undefined);
      assert.equal(process.orphanReceipts[0]?.pid, 25552);
      const receipt = await latest(context);
      assert.equal(receipt?.generation, 3);
      assert.equal(receipt?.stoppedAt, undefined);
      assert.equal((await startManagedService(context, RECORD, DEFINITION)).status, "blocked");
      assert.equal(process.calls.starts, 0);
    },
    {
      orphan: {
        settled: false,
        reason: "process-unknown: no verifiable process identity is persisted",
      },
    },
  );
});

test("orphaned takeover defers to a live owner route instead of terminating", async () => {
  await fixture(
    async (context, process) => {
      const receipt = seedStuckReceipt(STUCK_TREE);
      await context.store.saveServiceReceipt(receipt);
      context.ownerChannel = {
        publish: async () => {},
        remove: async () => {},
        request: async () => ({
          status: "reused",
          receipt: {
            ...receipt,
            state: "running",
            urls: ["http://127.0.0.1:5173"],
            healthCheckedAt: RECORD.updatedAt,
          },
        }),
        disposeAndWait: async () => {},
      };
      const result = await stopManagedService(context, RECORD, DEFINITION.serviceId);
      assert.equal(result.status, "blocked");
      assert.equal(result.receipt?.state, "unknown");
      assert.equal(process.calls.orphanTerminations, 0);
      assert.equal((await latest(context))?.state, "running");
    },
    { orphan: { settled: true } },
  );
});

test("orphaned takeover keeps the receipt untouched when termination is unconfirmed", async () => {
  await fixture(
    async (context, process) => {
      await context.store.saveServiceReceipt(seedStuckReceipt(STUCK_TREE));
      const result = await stopManagedService(context, RECORD, DEFINITION.serviceId);
      assert.equal(result.status, "stopFailed");
      assert.match(result.reason ?? "", /orphaned service tree/);
      assert.equal(process.calls.orphanTerminations, 1);
      const receipt = await latest(context);
      assert.equal(receipt?.state, "running");
      assert.equal(receipt?.stoppedAt, undefined);
      assert.deepEqual(receipt?.urls, ["http://127.0.0.1:5173"]);
    },
    { orphan: { settled: false } },
  );
});

test("takeover generation change during termination requires restart without overwriting", async () => {
  await fixture(
    async (context, process) => {
      await context.store.saveServiceReceipt(seedStuckReceipt(STUCK_TREE));
      const original = process.port.terminateOrphanedTree!;
      process.port.terminateOrphanedTree = async (params) => {
        await context.store.saveServiceReceipt({
          ...seedStuckReceipt(STUCK_TREE),
          generation: 4,
          state: "stopped",
          urls: [],
          stoppedAt: RECORD.updatedAt,
        });
        return original(params);
      };
      const result = await stopManagedService(context, RECORD, DEFINITION.serviceId);
      assert.equal(result.status, "needsRestart");
      assert.equal((await latest(context))?.generation, 4);
      assert.equal((await latest(context))?.state, "stopped");
    },
    { orphan: { settled: true } },
  );
});
