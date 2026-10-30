import assert from "node:assert/strict";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { cleanupDiagnosticFiles, createDailyDiagnosticQueue } from "./dailyDiagnosticRetention.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-daily-diagnostic-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("daily cleanup uses dated names and undated mtimes, preserving unrelated files and today's content", async (t) => {
  const root = await fixture(t);
  const now = new Date(2026, 9, 30, 12);
  const yesterday = new Date(2026, 9, 29, 23, 59);
  for (const name of [
    "2026-10-29.log",
    "2026-10-30.log",
    "lcode-2026-10-29.jsonl",
    "old.dmp",
    "old.dmp.json",
    "today.ips",
    "credentials.json",
    ".tokens",
  ]) {
    await writeFile(join(root, name), "keep today's content");
    await utimes(
      join(root, name),
      yesterday,
      name === "old.dmp" || name === "old.dmp.json" ? yesterday : now,
    );
  }
  const result = await cleanupDiagnosticFiles({ directory: root, now });
  assert.deepEqual(result.failedFiles, []);
  assert.deepEqual(
    (await readdir(root)).sort(),
    [".tokens", "2026-10-30.log", "credentials.json", "today.ips"].sort(),
  );
  assert.equal(await readFile(join(root, "2026-10-30.log"), "utf8"), "keep today's content");
  assert.deepEqual((await cleanupDiagnosticFiles({ directory: root, now })).deletedFiles, []);
});

test("cleanup skips linked roots and children and reports unreadable roots without expanding its scope", async (t) => {
  const root = await fixture(t);
  const logs = join(root, "logs");
  const outside = join(root, "outside");
  await mkdir(logs);
  await mkdir(outside);
  await writeFile(join(outside, "2026-10-29.log"), "outside");
  const linked = join(logs, "linked");
  await symlink(outside, linked, process.platform === "win32" ? "junction" : "dir");
  const now = new Date(2026, 9, 30);
  await cleanupDiagnosticFiles({ directory: logs, now, recursive: true });
  await cleanupDiagnosticFiles({ directory: linked, now, recursive: true });
  assert.equal(await readFile(join(outside, "2026-10-29.log"), "utf8"), "outside");
  assert.deepEqual(
    (await cleanupDiagnosticFiles({ directory: join(root, "missing"), now })).failedFiles,
    [],
  );
  const notDirectory = join(root, "not-directory");
  await writeFile(notDirectory, "keep");
  assert.deepEqual((await cleanupDiagnosticFiles({ directory: notDirectory, now })).failedFiles, [
    notDirectory,
  ]);
});

test("queued writes await cleanup, preserve same-day order, and roll over without a timer", async (t) => {
  const root = await fixture(t);
  let now = new Date(2026, 11, 31, 23, 59);
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queue = createDailyDiagnosticQueue({
    now: () => now,
    cleanup: async (date) => {
      events.push(`cleanup:${date.getDate()}`);
      await gate;
      await cleanupDiagnosticFiles({ directory: root, now: date });
      return true;
    },
  });
  const first = queue.run(async () => {
    events.push("write:1");
    await writeFile(join(root, "2026-12-31.log"), "old");
  });
  const second = queue.run(async () => {
    events.push("write:2");
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["cleanup:31"]);
  release();
  await Promise.all([first, second]);
  now = new Date(2027, 0, 1);
  await queue.run(async () => {
    await assert.rejects(access(join(root, "2026-12-31.log")), { code: "ENOENT" });
    events.push("write:3");
  });
  assert.deepEqual(events, ["cleanup:31", "write:1", "write:2", "cleanup:1", "write:3"]);
});

test("midnight during cleanup drops old queued records, and failed cleanup and writes can retry", async () => {
  let now = new Date(2026, 9, 29, 23, 59);
  let cleanups = 0;
  const queue = createDailyDiagnosticQueue({
    now: () => now,
    cleanup: async () => {
      cleanups += 1;
      now = new Date(2026, 9, 30);
      return cleanups > 1;
    },
  });
  let written = false;
  await queue.run(async () => {
    written = true;
  });
  assert.equal(written, false);
  await assert.rejects(
    queue.run(async () => {
      throw Error("write failed");
    }),
    /write failed/,
  );
  await queue.run(async () => {
    written = true;
  });
  assert.equal(written, true);
  assert.equal(cleanups, 2);
});

test("calendar cutoff preserves today's midnight across DST instead of using a rolling 24 hours", async (t) => {
  const root = await fixture(t);
  const now = new Date(2026, 2, 8, 12);
  const previousDay = new Date(2026, 2, 7, 23, 59);
  const midnight = new Date(2026, 2, 8);
  for (const [name, time] of [
    ["old.jsonl", previousDay],
    ["today.jsonl", midnight],
  ] as const) {
    const path = join(root, name);
    await writeFile(path, name);
    await utimes(path, time, time);
  }
  await cleanupDiagnosticFiles({ directory: root, now });
  assert.deepEqual(await readdir(root), ["today.jsonl"]);
});

test("failed cleanup retries on the same day and durable mutations survive midnight", async () => {
  let now = new Date(2026, 9, 29, 23, 59);
  let attempts = 0;
  const events: string[] = [];
  const queue = createDailyDiagnosticQueue({
    now: () => now,
    cleanup: async () => {
      attempts += 1;
      return attempts > 1;
    },
  });
  await queue.run(async () => {
    events.push("first");
  });
  const blocking = queue.run(async () => {
    now = new Date(2026, 9, 30);
  });
  const staleWrite = queue.run(async () => {
    events.push("stale");
  });
  const deletion = queue.run(
    async () => {
      events.push("delete");
    },
    { preserveAcrossDays: true },
  );
  await Promise.all([blocking, staleWrite, deletion]);
  assert.deepEqual(events, ["first", "delete"]);
  assert.equal(attempts, 3);
});
