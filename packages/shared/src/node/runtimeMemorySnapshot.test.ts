import assert from "node:assert/strict";
import test from "node:test";
import {
  createRuntimeMemoryBudget,
  MIB,
  readRuntimeMemorySnapshot,
} from "./runtimeMemoryBudget.js";

function fixture() {
  const root = "/sys/fs/cgroup";
  const leaf = `${root}/jobs/ssh`;
  const files: Record<string, string> = {
    "/proc/meminfo": `MemAvailable: ${12288 * 1024} kB\n`,
    "/proc/self/cgroup": "0::/jobs/ssh\n",
    [`${leaf}/memory.max`]: String(8192 * MIB),
    [`${leaf}/memory.current`]: String(8000 * MIB),
    [`${leaf}/memory.stat`]: `inactive_file ${4096 * MIB}\nfile_dirty 0\nfile_writeback 0\n`,
  };
  const reads: string[] = [];
  return {
    root,
    leaf,
    files,
    reads,
    probe: {
      platform: "linux" as NodeJS.Platform,
      totalBytes: 16384 * MIB,
      constrainedBytes: 8192 * MIB,
      availableBytes: (192 * MIB) as number | undefined,
      freeBytes: 12288 * MIB,
      readText: async (path: string) => {
        reads.push(path);
        if (!(path in files)) throw new Error("fixture file unavailable");
        return files[path]!;
      },
    },
  };
}

test("SSH cgroup clean inactive file cache allows admission without treating the maximum heap as RSS", async () => {
  const f = fixture();
  const snapshot = await readRuntimeMemorySnapshot(f.probe);
  assert.deepEqual(snapshot, { limitBytes: 8192 * MIB, availableBytes: 4288 * MIB });
  const lease = await createRuntimeMemoryBudget(async () => snapshot).acquire("agent");
  assert.equal(lease.heapMb, 1024);
  lease.release();
});

test("4 GiB, 2 GiB and 1 GiB SSH servers can admit a cold agent when clean cache is reclaimable", async () => {
  for (const [limit, used, cache, heap] of [
    [4096, 3800, 2048, 512],
    [2048, 1900, 1024, 256],
    [1024, 900, 512, 256],
  ] as const) {
    const f = fixture();
    f.probe.totalBytes = f.probe.constrainedBytes = limit * MIB;
    f.probe.availableBytes = (limit - used) * MIB;
    f.files[`${f.leaf}/memory.max`] = String(limit * MIB);
    f.files[`${f.leaf}/memory.current`] = String(used * MIB);
    f.files[`${f.leaf}/memory.stat`] =
      `inactive_file ${cache * MIB}\nfile_dirty 0\nfile_writeback 0\n`;
    const snapshot = await readRuntimeMemorySnapshot(f.probe);
    assert.equal(snapshot.availableBytes, (limit - used + cache) * MIB);
    const lease = await createRuntimeMemoryBudget(async () => snapshot).acquire("agent");
    assert.equal(lease.heapMb, heap);
    lease.release();
    f.files[`${f.leaf}/memory.stat`] =
      `inactive_file ${cache * MIB}\nfile_dirty ${cache * MIB}\nfile_writeback 0\n`;
    const pressure = await readRuntimeMemorySnapshot(f.probe);
    await assert.rejects(
      createRuntimeMemoryBudget(async () => pressure).acquire("agent"),
      /memory budget/,
    );
  }
});

test("dirty and writeback pages cannot grant startup capacity", async () => {
  const f = fixture();
  f.files[`${f.leaf}/memory.stat`] =
    `inactive_file ${4096 * MIB}\nfile_dirty ${3072 * MIB}\nfile_writeback ${1024 * MIB}\n`;
  const snapshot = await readRuntimeMemorySnapshot(f.probe);
  assert.equal(snapshot.availableBytes, 192 * MIB);
  await assert.rejects(
    createRuntimeMemoryBudget(async () => snapshot).acquire("agent"),
    /memory budget/,
  );
  f.files[`${f.leaf}/memory.stat`] =
    `inactive_file ${4096 * MIB}\nfile_dirty ${2048 * MIB}\nfile_writeback ${1024 * MIB}\n`;
  assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 1216 * MIB);
});

test("parent hard and high-water limits bound the child's cache credit", async () => {
  for (const file of ["memory.max", "memory.high"]) {
    const f = fixture();
    f.files[`${f.root}/jobs/${file}`] = String(4096 * MIB);
    f.files[`${f.root}/jobs/memory.current`] = String(4000 * MIB);
    f.files[`${f.root}/jobs/memory.stat`] = "inactive_file 0\nfile_dirty 0\nfile_writeback 0\n";
    const snapshot = await readRuntimeMemorySnapshot(f.probe);
    assert.deepEqual(snapshot, { limitBytes: 4096 * MIB, availableBytes: 96 * MIB });
    await assert.rejects(
      createRuntimeMemoryBudget(async () => snapshot).acquire("agent"),
      /memory budget/,
    );
  }
});

test("over-limit usage is subtracted before credit and host availability remains an upper bound", async () => {
  const f = fixture();
  f.probe.availableBytes = 0;
  f.files[`${f.leaf}/memory.current`] = String(9000 * MIB);
  assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 3288 * MIB);
  f.files["/proc/meminfo"] = `MemAvailable: ${300 * 1024} kB\n`;
  assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 300 * MIB);
  f.files["/proc/meminfo"] = "MemAvailable: 0 kB\n";
  assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 0);
});

test("cache credit is bounded by usage and counted only at the leaf", async () => {
  const f = fixture();
  f.files[`${f.leaf}/memory.max`] = "max";
  f.files[`${f.root}/jobs/memory.max`] = "max";
  f.files[`${f.root}/jobs/memory.current`] = String(8000 * MIB);
  f.files[`${f.root}/jobs/memory.stat`] = f.files[`${f.leaf}/memory.stat`]!;
  assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 4288 * MIB);
  f.files[`${f.leaf}/memory.current`] = String(100 * MIB);
  assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 292 * MIB);
});

test("missing, damaged and unreadable cache statistics grant no credit", async () => {
  for (const stat of [
    "",
    "inactive_file broken\nfile_dirty 0\nfile_writeback 0",
    "inactive_file 999999999999999999999\nfile_dirty 0\nfile_writeback 0",
    "inactive_file 1000\nfile_dirty -1\nfile_writeback 0",
    "inactive_file 1000\nfile_dirty 0",
  ]) {
    const f = fixture();
    f.files[`${f.leaf}/memory.stat`] = stat;
    assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 192 * MIB);
  }
  const f = fixture();
  delete f.files[`${f.leaf}/memory.current`];
  assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 192 * MIB);
});

test("v1 memory controller in a hybrid hierarchy uses total counters and preserves parent limits", async () => {
  const f = fixture();
  const leaf = `${f.root}/memory/jobs/ssh`;
  f.files["/proc/self/cgroup"] = "7:cpu,memory:/jobs/ssh\n0::/not-the-memory-controller\n";
  f.files[`${leaf}/memory.limit_in_bytes`] = String(8192 * MIB);
  f.files[`${leaf}/memory.usage_in_bytes`] = String(8000 * MIB);
  f.files[`${leaf}/memory.stat`] =
    `total_inactive_file ${4096 * MIB}\ntotal_dirty 0\ntotal_writeback 0\ninactive_file 0\ndirty 0\nwriteback 0\n`;
  assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 4288 * MIB);
  assert.ok(f.reads.every((path) => !path.includes("not-the-memory-controller")));
  f.files[`${f.root}/memory/jobs/memory.limit_in_bytes`] = String(4096 * MIB);
  f.files[`${f.root}/memory/jobs/memory.usage_in_bytes`] = String(4000 * MIB);
  f.files[`${f.root}/memory/jobs/memory.stat`] =
    "total_inactive_file 0\ntotal_dirty 0\ntotal_writeback 0\n";
  assert.deepEqual(await readRuntimeMemorySnapshot(f.probe), {
    limitBytes: 4096 * MIB,
    availableBytes: 96 * MIB,
  });
});

test("Windows and macOS keep a real zero; only an absent Node API falls back", async () => {
  for (const platform of ["win32", "darwin"] as const) {
    const f = fixture();
    f.probe.platform = platform;
    f.probe.availableBytes = 0;
    assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 0);
    f.probe.availableBytes = undefined;
    assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 8192 * MIB);
    assert.deepEqual(f.reads, []);
  }
});

test("cgroup paths cannot escape the controller root", async () => {
  const f = fixture();
  f.files["/proc/self/cgroup"] = "0::/../../outside\n";
  assert.equal((await readRuntimeMemorySnapshot(f.probe)).availableBytes, 192 * MIB);
  assert.ok(f.reads.every((path) => path.startsWith("/proc/")));
});
