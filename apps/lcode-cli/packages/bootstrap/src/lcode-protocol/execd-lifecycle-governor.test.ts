import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createDaemonExecutionAdapter,
  createExecdLeasePool,
  resolveExecdBinaryPath,
  type ExecdClientSnapshot,
  type ExecdLifecycleOwnerKind,
  type ManagedExecdHandle,
} from "@lcode/adapters/exec";
import {
  encodeProjectNativeValue,
  lcodeProcessChildProcessesResultSchema,
  lcodeProtocolMethods,
} from "@lcode/shared";
import { commandAckSchema, V4_METHODS } from "@lcode/shared/lcode-protocol-v4";
import type { LCodeApp } from "../app/types.js";
import { ExecdLifecycleGovernor } from "./execd-lifecycle-governor.js";
import { startProtocolResourceSampler } from "./resource-sampler.js";
import {
  MIB,
  REJECT_COOLDOWN_TICKS,
  RESUME_GRACE_DURATION_MS,
  SAMPLER_DRIFT_THRESHOLD_MS,
  type RuntimeMemorySnapshot,
} from "./execd-lifecycle-policy.js";
import { LCodeProtocolAgentServer } from "./server.js";

function makeMemory(availableMiB: number, limitMiB = 16_384): RuntimeMemorySnapshot {
  return {
    availableBytes: availableMiB * MIB,
    limitBytes: limitMiB * MIB,
    source: "host-free",
    usedBytes: (limitMiB - availableMiB) * MIB,
  } as unknown as RuntimeMemorySnapshot;
}

function createFakeHandle(options: {
  id: string;
  ownerKind?: ExecdLifecycleOwnerKind | "workspace-pool";
  idleSinceMonoMs: number;
  cachedFiles?: number;
  cachedOutlines?: number;
  fastRewakeCount?: number;
  vfsBytes?: number;
  isProtected?: () => boolean;
  hasUnsettledWork?: () => boolean;
  rejectParks?: number;
}): {
  handle: ManagedExecdHandle;
  calls: { trims: Array<{ stopWatchers: boolean; targetFileBytes: number }>; parks: number };
  setIdleSince: (ms: number) => void;
  setFastRewakeCount: (n: number) => void;
} {
  let tier: "active" | "trimmed" | "quiesced" | "cold" = "active";
  let running = true;
  let idleSince = options.idleSinceMonoMs;
  let fastRewakeCount = options.fastRewakeCount ?? 0;
  let remainingRejects = options.rejectParks ?? 0;
  const calls = {
    trims: [] as Array<{ stopWatchers: boolean; targetFileBytes: number }>,
    parks: 0,
  };

  const inspectSnapshot = (): ExecdClientSnapshot => ({
    running,
    parking: false,
    closing: false,
    closed: false,
    circuitOpen: false,
    exitUnconfirmed: false,
    tier: running ? tier : "cold",
    generation: 1,
    pid: running ? 40_000 : undefined,
    inFlightRequests: 0,
    activitySeq: 1,
    lastDemandStartMonoMs: idleSince,
    lastDemandEndMonoMs: idleSince,
    fastRewakeCount,
    lastKnownVfsBytes: running ? (options.vfsBytes ?? 16 * MIB) : 0,
    lastKnownCachedFiles: options.cachedFiles ?? 100,
    lastKnownCachedTrees: tier === "quiesced" ? 0 : 10,
    lastKnownCachedOutlines: options.cachedOutlines ?? 30,
    supportsTrimCache: true,
    supportsTryPark: true,
  });

  const handle: ManagedExecdHandle = {
    handleId: options.id,
    workspaceKey: `/ws/${options.id}`,
    ownerKind: options.ownerKind ?? "session",
    ownerId: options.id,
    leaseCount: () => 1,
    isProtected: () => options.isProtected?.() ?? false,
    hasUnsettledWork: () => options.hasUnsettledWork?.() ?? false,
    inspectSnapshot,
    async trimCache(params) {
      calls.trims.push({
        stopWatchers: Boolean(params.stopWatchers),
        targetFileBytes: params.targetFileBytes,
      });
      tier = params.stopWatchers ? "quiesced" : "trimmed";
      return {
        freedFileBytes: 8 * MIB,
        remainingFileBytes: params.targetFileBytes,
        remainingTrees: params.dropTrees ? 0 : 10,
        remainingOutlines: 30,
        activeWatchers: params.stopWatchers ? 0 : 1,
        generation: 1,
      };
    },
    async tryPark() {
      calls.parks += 1;
      if (remainingRejects > 0) {
        remainingRejects -= 1;
        return { status: "rejected", reason: "active_work", activeWorks: 1 };
      }
      running = false;
      tier = "cold";
      return { status: "parked", generation: 1, ackMs: 1, closeMs: 3, exitUnconfirmed: false };
    },
  };

  return {
    handle,
    calls,
    setIdleSince: (ms) => {
      idleSince = ms;
    },
    setFastRewakeCount: (n) => {
      fastRewakeCount = n;
    },
  };
}

test("R03, R04, R12 & R13: ExecdLifecycleGovernor enforces memory pressure tiers, business protection, sleep-resume grace, cache warmth bonus, backoff, and reject cooldown", async () => {
  let monoMs = 100_000;
  let wallMs = 1_700_000_000_000;
  let memory = makeMemory(8_192);
  let protectedA = true;
  let unsettledB = true;

  const governor = new ExecdLifecycleGovernor({
    mode: "full",
    nowMono: () => monoMs,
    nowWall: () => wallMs,
    readMemorySnapshot: async () => memory,
  });

  // Handle A: MRU, protected by active turn/permission -> allows L1 soft-trim, blocks L2/L3
  const hA = createFakeHandle({
    id: "mru_protected",
    idleSinceMonoMs: 100_000,
    isProtected: () => protectedA,
  });
  // Handle B: has unsettled background task -> blocks all L1/L2/L3 until background settles
  const hB = createFakeHandle({
    id: "bg_unsettled",
    idleSinceMonoMs: 80_000,
    hasUnsettledWork: () => unsettledB,
  });
  // Handle C: rich warm cache (>=500 files) -> gets 1.5x park threshold bonus (18m * 1.5 = 27m under normal non-MRU)
  const hC = createFakeHandle({
    id: "warm_repo",
    idleSinceMonoMs: 90_000,
    cachedFiles: 650,
    cachedOutlines: 180,
    rejectParks: 1,
  });
  governor.registerHandle(hA.handle);
  governor.registerHandle(hB.handle);
  governor.registerHandle(hC.handle);

  const syncClocksWithoutSleep = (nextMonoMs: number) => {
    monoMs = nextMonoMs;
    wallMs += 15_000;
  };

  // Advance 9 minutes under normal pressure (first tick sets lastTickWallMs baseline, so no drift):
  // - hA (MRU, protected, idle 9m >= 8m L1): L1 soft-trimmed (not parked/quiesced)
  // - hB (unsettled bg task): untouched
  // - hC (non-MRU, idle 9m10s >= 4m L1, < 10m L2): L1 soft-trimmed
  monoMs += 9 * 60_000;
  wallMs += 15_000;
  const tick1 = await governor.evaluateTick();
  assert.equal(tick1.pressureLevel, "normal");
  assert.equal(tick1.trimCount, 2);
  assert.equal(hA.calls.trims.length, 1);
  assert.equal(hA.calls.parks, 0);
  assert.equal(hB.calls.trims.length, 0);
  assert.equal(hC.calls.trims.length, 1);

  // Advance to 20 minutes idle: normal non-MRU base park is 18m, BUT hC has 650 cached files -> 27m effective park!
  // So at 20m idle, hC transitions to L2 Quiesce (>=10m) rather than premature L3 Park!
  syncClocksWithoutSleep(90_000 + 20 * 60_000);
  const tick2 = await governor.evaluateTick();
  assert.equal(tick2.quiesceCount, 1);
  assert.equal(tick2.parkCount, 0);
  assert.equal(hC.calls.trims.at(-1)?.stopWatchers, true);

  // R12 Sleep/Resume drift: wall clock jumps > 180s in one sampler tick -> enters 3-min resume grace!
  monoMs += 30 * 60_000;
  wallMs += SAMPLER_DRIFT_THRESHOLD_MS + 2 * 3600_000;
  const graceTick = await governor.evaluateTick();
  assert.equal(graceTick.inResumeGrace, true);
  assert.equal(graceTick.parkCount, 0, "must not park immediately upon laptop wake");

  // Expire resume grace via normal 15s wall steps; hC is >= 27m idle -> attempts TryPark, gets 1 rejection -> 5-tick cooldown!
  syncClocksWithoutSleep(monoMs + RESUME_GRACE_DURATION_MS + 1_000);
  const rejectTick = await governor.evaluateTick();
  assert.equal(rejectTick.inResumeGrace, false);
  assert.equal(rejectTick.rejectedCount, 1);
  assert.equal(hC.calls.parks, 1);

  for (let i = 0; i < REJECT_COOLDOWN_TICKS; i += 1) {
    monoMs += 15_000;
    wallMs += 15_000;
    const coolTick = await governor.evaluateTick();
    assert.equal(coolTick.parkCount, 0);
    assert.equal(hC.calls.parks, 1, `cooldown tick ${i + 1} must suppress retry`);
  }

  // Cooldown expired -> next tick parks hC!
  monoMs += 15_000;
  wallMs += 15_000;
  const parkC = await governor.evaluateTick();
  assert.equal(parkC.parkCount, 1);
  assert.equal(hC.handle.inspectSnapshot().running, false);

  // R04 & R03: Keep hA as MRU, settle hB's background task + drop host memory to critical (<512 MiB) -> non-MRU hB parks within 60s!
  unsettledB = false;
  hA.setIdleSince(monoMs - 10_000);
  hB.setIdleSince(monoMs - 65_000);
  memory = makeMemory(256);
  syncClocksWithoutSleep(monoMs + 5_000);
  const criticalTick = await governor.evaluateTick();
  assert.equal(criticalTick.pressureLevel, "critical");
  assert.equal(criticalTick.parkCount, 1, "settled background task must no longer block L3 park");
  assert.equal(hB.handle.inspectSnapshot().running, false);
  assert.equal(hA.handle.inspectSnapshot().running, true, "protected hA must still never park");

  // Early-rewake backoff check: fastRewakeCount=2 multiplies base threshold by 1.5^2 = 2.25x
  protectedA = false;
  memory = makeMemory(8_192);
  hA.setFastRewakeCount(2);
  hA.setIdleSince(monoMs - 40 * 60_000); // MRU base 35m * 2.25 = 78.75m -> 40m must NOT park!
  const backoffHold = await governor.evaluateTick();
  assert.equal(backoffHold.parkCount, 0);
  hA.setIdleSince(monoMs - 80 * 60_000);
  const backoffPark = await governor.evaluateTick();
  assert.equal(backoffPark.parkCount, 1);
});

test("R10, R11 & R14: LCodeProtocolAgentServer shares ExecdLeasePool with ProjectNativeServer, reports childProcesses & diagnostics, and reclaims on idle", async (t) => {
  const binaryPath = resolveExecdBinaryPath({ processEnv: {} });
  assert.ok(binaryPath);
  const workspace = await mkdtemp(join(tmpdir(), "lcode-gov-server-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const sampleFile = join(workspace, "index.ts");
  await writeFile(sampleFile, "export const SERVER_POOL_TOKEN = 42;\n", "utf8");

  const sharedPool = createExecdLeasePool();
  t.after(() => sharedPool.close());

  const server = new LCodeProtocolAgentServer({
    execdLeasePool: sharedPool,
    createLCodeApp: async (options) => {
      const adapter = createDaemonExecutionAdapter({
        fallbackPort: {
          async run() {
            throw new Error("unused");
          },
        },
        workspaceRoot: workspace,
        workspaceIdentity: workspace,
        execdLeasePool: options?.execdLeasePool,
        ownerKind: "session",
        ownerId: options?.sessionId ?? "sess_test",
      });
      // Trigger warm daemon via session adapter
      const glob = await adapter.vfsGlob?.({ path: workspace, patterns: ["*.ts"] });
      assert.equal(glob?.files.length, 1);
      return {
        sessionId: options?.sessionId,
        runtime: {
          subscribeEvents: () => () => {},
          beginShutdown: () => {},
          hasResidencyBlockingWork: () => false,
        },
        listMcpChildProcesses: () => [],
        close: async () => {
          await adapter.close?.();
        },
      } as unknown as LCodeApp;
    },
  });
  t.after(() => server.shutdown());
  server["context"].requestClient = async (_method, _params, schema) =>
    schema.parse({ memoryEnabled: false, nativeSearchEnhancementsEnabled: true });

  let reqId = 0;
  const call = async (method: string, params: unknown) => {
    const id = ++reqId;
    const res = await server.handleMessage({ id, method, params });
    server.takePostResponseMessages(id);
    assert.ok(res && "result" in res, JSON.stringify(res));
    return res.result;
  };

  // 1. Create V4 session -> warms shared lcode-execd bucket
  const client = { clientId: "gov-client", issuedAt: Date.now() };
  const created = commandAckSchema.parse(
    await call(V4_METHODS.command, {
      ...client,
      commandId: "create-1",
      sessionId: null,
      type: "createSession",
      payload: { workspaceId: workspace },
    }),
  );
  assert.equal(created.status, "accepted");
  const sessionId = created.result?.type === "createSession" ? created.result.sessionId : "";
  assert.ok(sessionId);

  // 2. ProjectNativeServer on the same workspace shares the exact same ExecdLeasePool bucket (1 PID total!)
  const nativeRes = await call(lcodeProtocolMethods.projectNative, {
    workspace: {
      workspaceKey: workspace,
      workspacePath: workspace,
      workspaceIdentity: workspace,
    },
    request: {
      routeToken: "route_gov_1",
      ownerId: "cross_owner_1",
      callId: "call_1",
      operation: {
        port: "execution",
        method: "vfsGrep",
        args: [encodeProjectNativeValue({ path: workspace, pattern: "SERVER_POOL_TOKEN" })],
      },
    },
  });
  assert.ok(nativeRes);

  const diagActive = server.collectMemoryDiagnostics();
  assert.equal(diagActive["execd.buckets"], 1, "session + ProjectNativeServer must share 1 bucket");
  assert.equal(diagActive["execd.live"], 1);

  // 3. R14: process/childProcesses includes live lcode-execd PID & lifecycleState
  const childProcs = lcodeProcessChildProcessesResultSchema.parse(
    await call(lcodeProtocolMethods.processChildProcesses, {}),
  );
  const execdEntries = childProcs.processes.filter((p) => p.kind === "execd");
  assert.equal(execdEntries.length, 1);
  assert.equal(execdEntries[0]?.serverName, "lcode-execd");
  assert.equal(execdEntries[0]?.lifecycleState, "active");

  // 4. Discard unused prewarm session & probe workspace/readIdleState -> evicts idle ProjectNativeServer owner & closes shared execd!
  const discarded = commandAckSchema.parse(
    await call(V4_METHODS.command, {
      ...client,
      commandId: "discard-1",
      sessionId,
      type: "deleteSession",
      payload: {},
    }),
  );
  assert.equal(discarded.status, "accepted");
  const idleState = await call(lcodeProtocolMethods.workspaceReadIdleState, {});
  assert.deepEqual(idleState, { idle: true });

  const childProcsAfter = lcodeProcessChildProcessesResultSchema.parse(
    await call(lcodeProtocolMethods.processChildProcesses, {}),
  );
  assert.equal(
    childProcsAfter.processes.filter((p) => p.kind === "execd").length,
    0,
    "all leases closed -> live execd PID must exit and disappear from childProcesses",
  );
  assert.equal(server.collectMemoryDiagnostics()["execd.live"], 0);
});

test("ExecdLifecycleGovernor refreshes active VFS stats without waking cold buckets and triggers elevated VFS pressure", async (t) => {
  let monoMs = 10_000;
  let wallMs = 1_700_000_000_000;
  let activeSeq = 1;
  let vfsBytes = 0;
  let cachedFiles = 0;
  let activeRefreshes = 0;
  let coldRefreshes = 0;

  const governor = new ExecdLifecycleGovernor({
    mode: "observe",
    nowMono: () => monoMs,
    nowWall: () => wallMs,
    readMemorySnapshot: async () => makeMemory(8_192),
  });

  const activeHandle: ManagedExecdHandle = {
    handleId: "active_bucket",
    workspaceKey: "/ws/active",
    ownerKind: "session",
    ownerId: "sess_active",
    leaseCount: () => 1,
    isProtected: () => false,
    hasUnsettledWork: () => false,
    inspectSnapshot: () => ({
      running: true,
      parking: false,
      closing: false,
      closed: false,
      circuitOpen: false,
      exitUnconfirmed: false,
      tier: "active",
      generation: 1,
      pid: 41_000,
      inFlightRequests: 0,
      activitySeq: activeSeq,
      lastDemandStartMonoMs: 5_000,
      lastDemandEndMonoMs: 5_000,
      fastRewakeCount: 0,
      lastKnownVfsBytes: vfsBytes,
      lastKnownCachedFiles: cachedFiles,
      lastKnownCachedTrees: 1,
      lastKnownCachedOutlines: 0,
    }),
    refreshStats: async () => {
      activeRefreshes += 1;
      vfsBytes = 200 * MIB;
      cachedFiles = 600;
    },
    trimCache: async () => "unsupported",
    tryPark: async () => ({ status: "unsupported" }),
  };

  const coldHandle: ManagedExecdHandle = {
    ...activeHandle,
    handleId: "cold_bucket",
    inspectSnapshot: () => ({
      ...activeHandle.inspectSnapshot(),
      running: false,
      tier: "cold",
      pid: undefined,
      lastKnownVfsBytes: 0,
      lastKnownCachedFiles: 0,
    }),
    refreshStats: async () => {
      coldRefreshes += 1;
    },
  };

  governor.registerHandle(activeHandle);
  governor.registerHandle(coldHandle);

  const tick1 = await governor.evaluateTick();
  assert.equal(activeRefreshes, 1, "active handle must refresh stats on first changed tick");
  assert.equal(coldRefreshes, 0, "cold handle must never invoke refreshStats (R01)");
  assert.equal(
    tick1.pressureLevel,
    "elevated",
    "refreshed >192MiB VFS must trigger elevated pressure",
  );
  assert.equal(governor.collectMemoryDiagnostics()["execd.lastKnownVfsBytes"], 200 * MIB);

  // Unchanged activitySeq -> skip redundant stats IPC
  monoMs += 60_000;
  wallMs += 60_000;
  await governor.evaluateTick();
  assert.equal(activeRefreshes, 1, "unchanged (generation, activitySeq) should not re-poll stats");

  // New activity -> refresh stats again
  activeSeq += 1;
  monoMs += 60_000;
  wallMs += 60_000;
  await governor.evaluateTick();
  assert.equal(activeRefreshes, 2, "incremented activitySeq must trigger fresh stats sync");

  // Real lcode-execd daemon integration: vfsGrep populates VFS bytes visible after governor tick
  const binaryPath = resolveExecdBinaryPath({ allowDevRepoFallback: true });
  if (!binaryPath) return;
  const workspace = await mkdtemp(join(tmpdir(), "lcode-gov-vfs-stats-"));
  const pool = createExecdLeasePool();
  const realGov = new ExecdLifecycleGovernor({
    mode: "observe",
    leasePool: pool,
    readMemorySnapshot: async () => makeMemory(8_192),
  });
  const adapter = createDaemonExecutionAdapter({
    workspaceRoot: workspace,
    execdBinaryPath: binaryPath,
    execdLeasePool: pool,
    ownerKind: "session",
    ownerId: "sess_real_stats",
  });
  t.after(async () => {
    await adapter.close?.();
    await pool.close();
    await rm(workspace, { recursive: true, force: true });
  });
  await writeFile(
    join(workspace, "sample.ts"),
    `export const MARK = "${"x".repeat(4096)}";\n`,
    "utf8",
  );
  const grepRes = await adapter.vfsGrep?.({ path: workspace, pattern: "MARK" });
  assert.ok(grepRes && grepRes.numMatches >= 1);
  await realGov.evaluateTick();
  assert.ok(
    (realGov.collectMemoryDiagnostics()["execd.lastKnownVfsBytes"] ?? 0) >= 4096,
    "real lcode-execd VFS bytes must be reflected in memory diagnostics after governor tick",
  );
});

test("startProtocolResourceSampler logs refreshed execd VFS bytes on the same tick without 60s lag", async () => {
  let tickCallback: (() => void) | undefined;
  let vfsBytes = 0;
  const rebalanceDeferred = Promise.withResolvers<void>();
  const sent: unknown[] = [];
  const logged: Array<Record<string, unknown>> = [];
  const fakeServer = {
    rebalanceResidentSessions() {},
    async rebalanceExecdLifecycle() {
      await rebalanceDeferred.promise;
      vfsBytes = 12_345;
    },
    pruneSessionEventStores() {
      return 0;
    },
    pruneDetachedChildPublishers() {
      return 0;
    },
    collectMemoryDiagnostics() {
      return { "execd.live": 1, "execd.lastKnownVfsBytes": vfsBytes };
    },
  };
  const fakeLogger = {
    debug() {},
    info(_msg: string, ctx?: Record<string, unknown>) {
      if (ctx) logged.push(ctx);
    },
    warn() {},
    error() {},
  };
  let monoNs = 1_000_000_000n;
  const sampler = startProtocolResourceSampler(
    fakeServer as never,
    (msg) => sent.push(msg),
    fakeLogger as never,
    {
      readMonotonicTimeNs: () => monoNs,
      timer: {
        setInterval(cb) {
          tickCallback = cb;
          return {};
        },
        clearInterval() {},
      },
    },
  );
  assert.ok(sampler && tickCallback);
  monoNs += 60_000_000_000n;
  tickCallback();
  // processResourceSample sends synchronously before async rebalance completes
  assert.equal(sent.length, 1);
  assert.equal(logged.length, 0);
  rebalanceDeferred.resolve();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(logged.length, 1);
  assert.equal(logged[0]?.event, "lcode_protocol.process.memory_sample");
  assert.equal(
    (logged[0]?.counters as Record<string, number> | undefined)?.["execd.lastKnownVfsBytes"],
    12_345,
    "memory_sample must capture post-rebalance VFS bytes on the same tick",
  );
  sampler.stop();
});
