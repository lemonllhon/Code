import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deleteModelIODebugRecords, writeModelIODebugRecord } from "./runner-debug-writer.js";

for (const full of [false, true]) {
  test(`model-I/O resets old session files before append, including full retention=${full}`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "lcode-model-io-daily-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const old = new Date();
    old.setDate(old.getDate() - 1);
    for (const name of ["model-io-session.jsonl", "model-io-other.jsonl"]) {
      await writeFile(join(directory, name), "yesterday's record\n");
      await utimes(join(directory, name), old, old);
    }
    await writeFile(join(directory, "keep.json"), "config");
    await writeModelIODebugRecord(
      { sessionId: "session", request: { messages: [] } },
      directory,
      true,
      full,
    );
    const first = JSON.parse(
      (await readFile(join(directory, "model-io-session.jsonl"), "utf8")).trim(),
    );
    assert.equal(first.sessionId, "session");
    assert.deepEqual((await readdir(directory)).sort(), ["keep.json", "model-io-session.jsonl"]);
    await writeModelIODebugRecord(
      { sessionId: "session", request: { messages: [] } },
      directory,
      true,
      full,
    );
    assert.equal(
      (await readFile(join(directory, "model-io-session.jsonl"), "utf8")).trim().split("\n").length,
      2,
    );
  });
}

test("a running model-I/O session starts a new baseline on the next day", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-model-io-rollover-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = new Date();
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  await writeModelIODebugRecord(
    { sessionId: "session", requestId: "old", request: { messages: [] } },
    directory,
    true,
  );
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12);
  t.mock.timers.setTime(tomorrow.getTime());
  await writeModelIODebugRecord(
    { sessionId: "session", requestId: "new", request: { messages: [] } },
    directory,
    true,
  );
  const lines = (await readFile(join(directory, "model-io-session.jsonl"), "utf8"))
    .trim()
    .split("\n");
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]!).requestId, "new");
});

test("permanent deletion waits for already admitted asynchronous writes that create the directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-model-io-purge-order-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "new-directory");
  const write = writeModelIODebugRecord({ sessionId: "session", request: {} }, directory, true);
  const deletion = deleteModelIODebugRecords(["session"], [directory]);
  await Promise.all([write, deletion]);
  assert.deepEqual(await readdir(directory), []);
});
