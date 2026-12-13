import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExecdCommandSpec } from "./execd-protocol.types.js";
import { createExecdLeasePool, resolveExecdBinaryPath, type ExecdLifecycleEvent } from "./index.js";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function makeNodeSleepCommand(ms: number, output: string): ExecdCommandSpec {
  return {
    mode: "argv",
    file: process.execPath,
    args: ["-e", `setTimeout(() => process.stdout.write(${JSON.stringify(output)}), ${ms})`],
  };
}

test("R15: ExecdLeasePool shares physical lcode-execd across identical workspace+env leases, isolates custom env, and surgically cancels single closed lease", async (t) => {
  const binaryPath = resolveExecdBinaryPath({ processEnv: {} });
  assert.ok(binaryPath, "expected compiled lcode-execd binary");

  const workspace = await mkdtemp(join(tmpdir(), "lcode-execd-pool-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await writeFile(
    join(workspace, "alpha.ts"),
    "export function greetPool(): string { return 'shared_vfs_hit'; }\n",
    "utf8",
  );

  const events: Array<ExecdLifecycleEvent & { bucketId: string; ownerKind: string }> = [];
  const pool = createExecdLeasePool({
    onLifecycleEvent: (ev) => events.push(ev),
  });
  t.after(() => pool.close());

  const baseEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "" };
  const leaseA = pool.acquireLease({
    workspaceKey: workspace,
    binaryPath,
    spawnEnv: { ...baseEnv },
    ownerKind: "session",
    ownerId: "sess_A",
  });
  const leaseB = pool.acquireLease({
    workspaceKey: workspace,
    binaryPath,
    spawnEnv: { ...baseEnv },
    ownerKind: "session",
    ownerId: "sess_B",
  });

  // Warm VFS via leaseA, then read via leaseB -> both share 1 physical daemon PID
  const outlineA = await leaseA.outline({ path: join(workspace, "alpha.ts") });
  assert.equal(outlineA?.error, undefined);
  assert.ok((outlineA?.symbols.length ?? 0) >= 1);
  const grepB = await leaseB.vfsGrep({
    path: workspace,
    pattern: "shared_vfs_hit",
  });
  assert.equal(grepB?.files.length, 1);

  const liveShared = pool.listLiveProcesses();
  assert.equal(liveShared.length, 1, "identical workspace+env must share 1 lcode-execd process");
  const sharedPid = liveShared[0]!.pid;
  assert.equal(liveShared[0]!.leaseCount, 2);
  assert.equal(liveShared[0]!.ownerKind, "workspace-pool");
  assert.ok(isPidAlive(sharedPid));

  // Lease with custom proxy environment must isolate into a separate bucket + PID
  const leaseProxy = pool.acquireLease({
    workspaceKey: workspace,
    binaryPath,
    spawnEnv: { ...baseEnv, HTTPS_PROXY: "http://127.0.0.1:18080" },
    ownerKind: "session",
    ownerId: "sess_proxy",
  });
  const proxyGlob = await leaseProxy.vfsGlob({ path: workspace, patterns: ["*.ts"] });
  assert.equal(proxyGlob?.files.length, 1);

  const liveWithProxy = pool.listLiveProcesses();
  assert.equal(liveWithProxy.length, 2, "distinct spawnEnv must isolate into a second process");
  const proxyPid = liveWithProxy.find((p) => p.pid !== sharedPid)?.pid;
  assert.ok(proxyPid && proxyPid !== sharedPid);

  // Surgical single-lease close: closing leaseA cancels leaseA's in-flight command
  // WITHOUT disturbing leaseB's concurrent command on the same lcode-execd PID.
  const runA = leaseA.startManagedRun({
    command: makeNodeSleepCommand(3_000, "should_not_finish"),
    cwd: workspace,
    timeoutMs: 10_000,
  });
  const runB = leaseB.startManagedRun({
    command: makeNodeSleepCommand(250, "lease_b_ok"),
    cwd: workspace,
    timeoutMs: 10_000,
  });

  await new Promise((r) => setTimeout(r, 75));
  await leaseA.close();

  const [resA, resB] = await Promise.all([runA.completion, runB.completion]);
  assert.ok(
    resA === undefined ||
      resA.kind !== "completed" ||
      resA.outcome.cancelled ||
      resA.outcome.exit_code !== 0,
    "closed leaseA command must be cancelled",
  );
  assert.equal(resB?.kind, "completed", "sibling leaseB command must still complete");
  if (resB?.kind === "completed") {
    assert.equal(resB.outcome.cancelled, false);
    assert.equal(resB.outcome.exit_code, 0);
    assert.equal(resB.outcome.stdout.text, "lease_b_ok");
  }
  assert.ok(isPidAlive(sharedPid), "shared daemon must remain alive while leaseB is open");

  // Closing the last lease in the shared bucket immediately terminates sharedPid
  await leaseB.close();
  assert.equal(isPidAlive(sharedPid), false, "sharedPid must exit once last lease closes");
  assert.equal(isPidAlive(proxyPid), true, "isolated proxyPid must remain alive");

  await leaseProxy.close();
  assert.equal(isPidAlive(proxyPid), false, "proxyPid must exit once proxy lease closes");
  assert.ok(events.some((e) => e.type === "spawned"));
});
