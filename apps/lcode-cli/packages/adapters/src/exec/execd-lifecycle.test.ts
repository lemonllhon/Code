import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ExecdClient } from "./execd-client.js";
import {
  createDaemonExecutionAdapter,
  resolveExecdBinaryPath,
  type ExecdLifecycleEvent,
} from "./index.js";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

async function createMockDaemonEnv(dir: string, mode: string): Promise<NodeJS.ProcessEnv> {
  const scriptPath = join(dir, `mock-execd-${mode}.cjs`);
  const code = `
const readline = require("node:readline");
const { PassThrough } = require("node:stream");
const realStdin = process.stdin;
const fakeStdin = new PassThrough();
Object.defineProperty(process, "stdin", { value: fakeStdin, configurable: true });
const mode = process.env.MOCK_EXECD_MODE || "";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let spawnCounter = 0;
const rl = readline.createInterface({ input: realStdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.op === "ping") {
    const base = {
      event: "pong",
      id: msg.id,
      protocol_version: 1,
      version: "0.1.0",
      pid: process.pid,
      platform: process.platform,
      cache_generation: 1,
      cache_bytes: 1024,
    };
    if (mode === "legacy_pong") {
      send(base);
    } else {
      send({ ...base, capabilities: ["trim_cache", "try_park"] });
    }
    return;
  }
  if (msg.op === "vfs_glob") {
    spawnCounter += 1;
    send({
      event: "vfs_glob_completed",
      id: msg.id,
      duration_ms: 1,
      files: ["mock-" + process.pid + "-" + spawnCounter + ".ts"],
      total_candidates: 1,
      candidate_limited: false,
    });
    return;
  }
  if (msg.op === "invalidate") {
    send({ event: "invalidate_ack", id: msg.id, generation: 1 });
    return;
  }
  if (msg.op === "exec_run") {
    if (mode === "disconnect_after_run") {
      setTimeout(() => process.exit(1), 25);
      return;
    }
    send({
      event: "completed",
      id: msg.id,
      outcome: {
        status: "completed",
        exit_code: 0,
        stdout: { text: "mock_run_ok", bytes: 11, truncated: false },
        stderr: { text: "", bytes: 0, truncated: false },
        duration_ms: 1,
        timed_out: false,
        cancelled: false,
        engine: "external",
      },
    });
    return;
  }
  if (msg.op === "try_park") {
    const delayMs = mode === "delayed_park" ? 90 : 0;
    setTimeout(() => {
      send({
        event: "park_result",
        id: msg.id,
        accepted: true,
        active_works: 0,
        lingering_pipe_readers: 0,
      });
      if (mode === "hung_park") {
        setInterval(() => {}, 60_000);
      } else {
        setTimeout(() => process.exit(0), 10);
      }
    }, delayMs);
    return;
  }
  if (msg.op === "shutdown") {
    send({ event: "shutdown_ack", id: msg.id });
    if (mode === "hung_park" || mode === "hung_shutdown") {
      setInterval(() => {}, 60_000);
    } else {
      setTimeout(() => process.exit(0), 5);
    }
  }
});
`;
  await writeFile(scriptPath, code, "utf8");
  const normalized = scriptPath.replaceAll("\\", "/");
  return {
    PATH: process.env.PATH ?? "",
    MOCK_EXECD_MODE: mode,
    NODE_OPTIONS: `--require "${normalized}"`,
  };
}

test("R01: cold, parked, and disabled clients never spawn lcode-execd on trimCache, tryPark, stats, or invalidate", async (t) => {
  const binaryPath = resolveExecdBinaryPath({ processEnv: {} });
  assert.ok(binaryPath);
  const workspace = await mkdtemp(join(tmpdir(), "lcode-execd-r01-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const events: ExecdLifecycleEvent[] = [];
  const client = new ExecdClient(
    binaryPath,
    { PATH: process.env.PATH ?? "" },
    { onLifecycleEvent: (e) => events.push(e) },
  );
  t.after(() => client.close());

  assert.equal(await client.stats(), undefined);
  assert.equal(
    await client.trimCache({
      targetFileBytes: 0,
      dropTrees: false,
      dropOutlines: false,
      stopWatchers: false,
    }),
    undefined,
  );
  const coldPark = await client.tryPark();
  assert.equal(coldPark.status, "skipped");
  await client.invalidate([join(workspace, "none.ts")]);
  assert.equal(client.inspectSnapshot().generation, 0);
  assert.equal(client.isRunning(), false);
  assert.equal(events.length, 0);

  const disabledAdapter = createDaemonExecutionAdapter({
    fallbackPort: {
      async run() {
        throw new Error("unused");
      },
    },
    workspaceRoot: workspace,
    processEnv: { LCODE_EXECD_DISABLED: "1" },
  });
  await disabledAdapter.invalidatePaths?.([join(workspace, "none.ts")]);
  assert.equal(await disabledAdapter.getDaemonStats?.(), undefined);
});

test("R02 & R09: real lcode-execd traverses L0 -> L1 Soft-Trim -> L2 Quiesce -> L3 TryPark -> G+1 rewake with fresh disk content", async (t) => {
  const binaryPath = resolveExecdBinaryPath({ processEnv: {} });
  assert.ok(binaryPath);
  const workspace = await mkdtemp(join(tmpdir(), "lcode-execd-r02-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const targetFile = join(workspace, "module.ts");
  await writeFile(
    targetFile,
    "export class AlphaEngine {\n  version(): string { return 'v1_before_park'; }\n}\n",
    "utf8",
  );

  const events: ExecdLifecycleEvent[] = [];
  const client = new ExecdClient(
    binaryPath,
    { PATH: process.env.PATH ?? "" },
    { onLifecycleEvent: (e) => events.push(e) },
  );
  t.after(() => client.close());

  // L0 Active: populate file cache, tree-sitter AST tree, outline cache, and directory watcher
  const outline = await client.outline({ path: targetFile, workspaceRoot: workspace });
  assert.equal(outline?.error, undefined);
  assert.ok((outline?.symbols.length ?? 0) >= 1);
  const grepV1 = await client.vfsGrep({ path: workspace, pattern: "v1_before_park" });
  assert.equal(grepV1?.files.length, 1);

  const snap0 = client.inspectSnapshot();
  assert.equal(snap0.running, true);
  assert.equal(snap0.tier, "active");
  assert.equal(snap0.generation, 1);
  const gen1Pid = snap0.pid!;
  assert.ok(gen1Pid > 0 && isPidAlive(gen1Pid));

  // L1 Soft-Trim: evict file content bytes while preserving parsed trees, outlines, and watchers
  const l1 = await client.trimCache({
    targetFileBytes: 0,
    dropTrees: false,
    dropOutlines: false,
    stopWatchers: false,
  });
  assert.ok(l1 && l1 !== "unsupported");
  assert.ok(l1.freedFileBytes > 0);
  assert.equal(l1.remainingFileBytes, 0);
  assert.ok(l1.remainingTrees >= 1, "L1 must preserve tree-sitter AST trees");
  assert.ok(l1.remainingOutlines >= 1, "L1 must preserve symbol outlines");
  assert.ok(l1.activeWatchers >= 1, "L1 must keep directory watcher active");
  assert.equal(client.inspectSnapshot().tier, "trimmed");

  // L2 Quiesce: stop directory watchers and drop AST trees while keeping lightweight outlines
  const l2 = await client.trimCache({
    targetFileBytes: 0,
    dropTrees: true,
    dropOutlines: false,
    stopWatchers: true,
  });
  assert.ok(l2 && l2 !== "unsupported");
  assert.equal(l2.remainingTrees, 0);
  assert.ok(l2.remainingOutlines >= 1);
  assert.equal(l2.activeWatchers, 0);
  assert.equal(client.inspectSnapshot().tier, "quiesced");

  // L3 Atomic TryPark: real OS process exit confirmed
  const parked = await client.tryPark({
    generation: 1,
    activitySeq: client.inspectSnapshot().activitySeq,
  });
  assert.equal(parked.status, "parked");
  if (parked.status === "parked") {
    assert.equal(parked.exitUnconfirmed, false);
  }
  assert.equal(isPidAlive(gen1Pid), false, "parked generation 1 PID must have exited OS");
  assert.equal(client.isRunning(), false);
  assert.equal(client.inspectSnapshot().tier, "cold");

  // Mutate file while parked; invalidate stays cold (0 spawns); next demand spawns G+1 and reads fresh file
  await writeFile(
    targetFile,
    "export class AlphaEngine {\n  version(): string { return 'v2_after_park'; }\n}\n",
    "utf8",
  );
  await client.invalidate([targetFile]);
  assert.equal(client.isRunning(), false, "invalidate while parked must not wake daemon");

  const grepV2 = await client.vfsGrep({ path: workspace, pattern: "v2_after_park" });
  assert.equal(grepV2?.files.length, 1);
  const snap2 = client.inspectSnapshot();
  assert.equal(snap2.generation, 2);
  assert.ok(snap2.pid && snap2.pid !== gen1Pid);
  assert.equal(snap2.fastRewakeCount, 1);
  assert.ok(events.some((e) => e.type === "parked"));
});

test("R05 & R06: TryPark rejects during active work, queues concurrent callers during parking barrier, honors AbortSignal, and close() prevents resurrection", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-execd-r05-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // 1. Real daemon rejects tryPark while external job is running
  const realBin = resolveExecdBinaryPath({ processEnv: {} })!;
  const realClient = new ExecdClient(realBin, { PATH: process.env.PATH ?? "" });
  t.after(() => realClient.close());
  const activeRun = realClient.startManagedRun({
    command: {
      mode: "argv",
      file: process.execPath,
      args: ["-e", "setTimeout(() => process.stdout.write('done'), 250)"],
    },
    cwd: dir,
    timeoutMs: 5_000,
  });
  await new Promise((r) => setTimeout(r, 50));
  const rejected = await realClient.tryPark();
  assert.ok(rejected.status === "rejected" || rejected.status === "skipped");
  const activeRes = await activeRun.completion;
  assert.equal(activeRes?.kind, "completed");
  if (activeRes?.kind === "completed") {
    assert.equal(activeRes.outcome.exit_code, 0);
    assert.equal(activeRes.outcome.stdout.text, "done");
  }

  // 2. Delayed-park mock daemon: concurrent requests queue on parkingPromise, aborted caller drops cleanly, remaining spawn G+1 once
  const delayedEnv = await createMockDaemonEnv(dir, "delayed_park");
  const barrierClient = new ExecdClient(process.execPath, delayedEnv);
  t.after(() => barrierClient.close());
  const firstGlob = await barrierClient.vfsGlob({ path: dir, patterns: ["*.ts"] });
  assert.equal(firstGlob?.files.length, 1);
  const gen1Pid = barrierClient.inspectSnapshot().pid!;

  const parkPromise = barrierClient.tryPark();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(barrierClient.inspectSnapshot().parking, true);

  const abortCtrl = new AbortController();
  const abortedRun = barrierClient.run({
    command: { mode: "argv", file: process.execPath, args: ["-e", ""] },
    cwd: dir,
    signal: abortCtrl.signal,
  });
  const queuedGlob1 = barrierClient.vfsGlob({ path: dir, patterns: ["*.ts"] });
  const queuedGlob2 = barrierClient.vfsGlob({ path: dir, patterns: ["*.ts"] });
  const queuedInvalidate = barrierClient.invalidate([join(dir, "a.ts")]);
  setTimeout(() => abortCtrl.abort(), 15);

  const [parkRes, abortedRes, g1, g2] = await Promise.all([
    parkPromise,
    abortedRun,
    queuedGlob1,
    queuedGlob2,
    queuedInvalidate,
  ]);
  assert.equal(parkRes.status, "parked");
  assert.equal(abortedRes, undefined, "aborted waiter must never dispatch to G+1");
  assert.equal(g1?.files.length, 1);
  assert.equal(g2?.files.length, 1);
  assert.equal(barrierClient.inspectSnapshot().generation, 2, "must spawn G+1 only once");
  assert.notEqual(barrierClient.inspectSnapshot().pid, gen1Pid);

  // 3. close() during parking preempts queued requests and prevents G+1 resurrection
  const closeClient = new ExecdClient(process.execPath, delayedEnv);
  await closeClient.vfsGlob({ path: dir, patterns: ["*.ts"] });
  const p2 = closeClient.tryPark();
  await new Promise((r) => setTimeout(r, 15));
  const blockedGlob = closeClient.vfsGlob({ path: dir, patterns: ["*.ts"] });
  await closeClient.close();
  await p2;
  assert.equal(await blockedGlob, undefined);
  assert.equal(closeClient.isRunning(), false);
  assert.equal(closeClient.inspectSnapshot().generation, 1);
});

test("R07, R08 & R14: watchdog forces real OS exit on hung ACK, disconnect marks outcome_unknown, and legacy pong degrades gracefully", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-execd-r07-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // R07: Hung daemon sends park_result(accepted) + shutdown_ack but ignores EOF -> watchdog kills it and waits for real OS exit
  const hungEnv = await createMockDaemonEnv(dir, "hung_park");
  const hungClient = new ExecdClient(process.execPath, hungEnv);
  t.after(() => hungClient.close());
  await hungClient.vfsGlob({ path: dir, patterns: ["*.ts"] });
  const hungPid = hungClient.inspectSnapshot().pid!;
  assert.ok(isPidAlive(hungPid));
  const t0 = performance.now();
  const parkOutcome = await hungClient.tryPark();
  const elapsedMs = performance.now() - t0;
  assert.equal(parkOutcome.status, "parked");
  assert.ok(elapsedMs >= 200, `expected exit watchdog wait (>=200ms), got ${elapsedMs}ms`);
  assert.equal(isPidAlive(hungPid), false, "watchdog must terminate hung child before resolving");

  // R08: Post-dispatch crash sets outcome_unknown without replaying
  const crashEnv = await createMockDaemonEnv(dir, "disconnect_after_run");
  const crashClient = new ExecdClient(process.execPath, crashEnv);
  t.after(() => crashClient.close());
  const crashRes = await crashClient.run({
    command: { mode: "argv", file: "echo", args: ["1"] },
    cwd: dir,
  });
  assert.equal(crashRes?.kind, "outcome_unknown");

  // R14: Legacy binary without capabilities in pong returns unsupported without killing child
  const legacyEnv = await createMockDaemonEnv(dir, "legacy_pong");
  const legacyClient = new ExecdClient(process.execPath, legacyEnv);
  t.after(() => legacyClient.close());
  await legacyClient.vfsGlob({ path: dir, patterns: ["*.ts"] });
  const legacyPid = legacyClient.inspectSnapshot().pid!;
  assert.equal(
    await legacyClient.trimCache({
      targetFileBytes: 0,
      dropTrees: false,
      dropOutlines: false,
      stopWatchers: false,
    }),
    "unsupported",
  );
  const legacyPark = await legacyClient.tryPark();
  assert.equal(legacyPark.status, "unsupported");
  assert.equal(isPidAlive(legacyPid), true, "unsupported park must leave legacy daemon intact");
});
